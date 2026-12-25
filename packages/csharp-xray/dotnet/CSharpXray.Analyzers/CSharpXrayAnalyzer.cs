using System.Collections.Immutable;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Diagnostics;

namespace CSharpXray.Analyzers;

[DiagnosticAnalyzer(LanguageNames.CSharp)]
public sealed class CSharpXrayAnalyzer : DiagnosticAnalyzer
{
    public override ImmutableArray<DiagnosticDescriptor> SupportedDiagnostics =>
        ImmutableArray.Create(SyncOverAsyncRule, DisposableOwnershipRule);

    public static readonly DiagnosticDescriptor SyncOverAsyncRule = new(
        "CSX001",
        "Avoid synchronous waits on Task-like values",
        "Sync-over-Async blocks {0}",
        "Reliability",
        DiagnosticSeverity.Error,
        true,
        "Await Task and ValueTask results instead of reading Result or waiting synchronously.");

    public static readonly DiagnosticDescriptor DisposableOwnershipRule = new(
        "CSX006",
        "Dispose owned resources",
        "Owned {0} is not disposed or transferred explicitly",
        "Reliability",
        DiagnosticSeverity.Warning,
        true,
        "Use a using declaration, dispose explicitly, or transfer ownership intentionally.");

    public override void Initialize(AnalysisContext context)
    {
        context.ConfigureGeneratedCodeAnalysis(GeneratedCodeAnalysisFlags.None);
        context.EnableConcurrentExecution();
        context.RegisterSyntaxNodeAction(AnalyzeSyncOverAsync, SyntaxKind.SimpleMemberAccessExpression);
        context.RegisterSyntaxNodeAction(AnalyzeDisposableOwnership, SyntaxKind.ObjectCreationExpression);
    }

    private static void AnalyzeSyncOverAsync(SyntaxNodeAnalysisContext context)
    {
        var member = (MemberAccessExpressionSyntax)context.Node;
        ExpressionSyntax? receiver = member.Name.Identifier.ValueText switch
        {
            "Result" => member.Expression,
            "Wait" when member.Parent is InvocationExpressionSyntax { ArgumentList.Arguments.Count: 0 } => member.Expression,
            "GetResult" when member.Parent is InvocationExpressionSyntax
                && member.Expression is InvocationExpressionSyntax { Expression: MemberAccessExpressionSyntax { Name.Identifier.ValueText: "GetAwaiter" } getAwaiter } => getAwaiter.Expression,
            _ => null
        };
        if (receiver is null || !IsTaskLike(context.SemanticModel.GetTypeInfo(receiver, context.CancellationToken).Type))
        {
            return;
        }

        context.ReportDiagnostic(Diagnostic.Create(SyncOverAsyncRule, member.Parent is InvocationExpressionSyntax invocation ? invocation.GetLocation() : member.GetLocation(), receiver.ToString()));
    }

    private static void AnalyzeDisposableOwnership(SyntaxNodeAnalysisContext context)
    {
        var creation = (ObjectCreationExpressionSyntax)context.Node;
        if (creation.Parent is not EqualsValueClauseSyntax { Parent: VariableDeclaratorSyntax declarator })
        {
            return;
        }
        var declaration = declarator.Parent;
        var local = declaration?.Parent as LocalDeclarationStatementSyntax;
        var usingStatement = declarator.FirstAncestorOrSelf<UsingStatementSyntax>();
        if (local is null && usingStatement is null)
        {
            return;
        }

        var type = context.SemanticModel.GetTypeInfo(creation, context.CancellationToken).Type;
        if (type is null || (!Implements(type, "System.IDisposable") && !Implements(type, "System.IAsyncDisposable")))
        {
            return;
        }

        var symbol = context.SemanticModel.GetDeclaredSymbol(declarator, context.CancellationToken) as ILocalSymbol;
        if (symbol is null)
        {
            return;
        }

        var scope = declarator.FirstAncestorOrSelf<MemberDeclarationSyntax>() ?? declarator.SyntaxTree.GetRoot(context.CancellationToken);
        var references = scope.DescendantNodes().OfType<IdentifierNameSyntax>()
            .Where(identifier => SymbolEqualityComparer.Default.Equals(context.SemanticModel.GetSymbolInfo(identifier, context.CancellationToken).Symbol, symbol))
            .ToList();
        var explicitlyDisposed = references.Any(identifier => identifier.Parent is MemberAccessExpressionSyntax member
            && member.Name.Identifier.ValueText is "Dispose" or "DisposeAsync");
        var ownershipEscapes = references.Any(identifier => identifier.FirstAncestorOrSelf<ReturnStatementSyntax>() is not null
            || identifier.Parent is ArgumentSyntax
            || identifier.FirstAncestorOrSelf<AssignmentExpressionSyntax>() is not null);
        if ((local?.UsingKeyword != default && local is not null) || usingStatement is not null || explicitlyDisposed || ownershipEscapes)
        {
            return;
        }

        context.ReportDiagnostic(Diagnostic.Create(DisposableOwnershipRule, declarator.Identifier.GetLocation(), type.Name));
    }

    private static bool IsTaskLike(ITypeSymbol? type) => type is not null
        && type.Name is "Task" or "ValueTask"
        && type.ContainingNamespace.ToDisplayString() == "System.Threading.Tasks";

    private static bool Implements(ITypeSymbol type, string metadataName)
        => type.ToDisplayString() == metadataName || type.AllInterfaces.Any(item => item.ToDisplayString() == metadataName);
}
