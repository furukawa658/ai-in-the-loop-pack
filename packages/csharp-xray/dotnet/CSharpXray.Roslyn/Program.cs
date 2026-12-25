using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace CSharpXray.Roslyn;

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private static readonly JsonSerializerOptions McpJsonOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private static readonly HashSet<string> IgnoredDirectories = new(StringComparer.OrdinalIgnoreCase)
    {
        "bin", "obj", ".git", ".vs", "node_modules", "Migrations", "dist", "dist-ts"
    };

    private static readonly HashSet<string> DisposableTypeNames = new(StringComparer.Ordinal)
    {
        "SqlConnection", "NpgsqlConnection", "SqliteConnection", "FileStream", "MemoryStream", "StreamWriter", "StreamReader"
    };

    public static async Task<int> Main(string[] args)
    {
        try
        {
            if (args is ["mcp"])
            {
                await RunMcpServerAsync();
                return 0;
            }
            if (args.Length < 2 || args[0] is not ("analyze-file" or "analyze-project" or "compile-project"))
            {
                throw new ArgumentException("Usage: csharp-xray-roslyn <mcp|analyze-file <file>|analyze-project <directory>|compile-project <directory>>");
            }

            var maxFiles = args.Length > 2 && int.TryParse(args[2], out var parsedMaxFiles) ? parsedMaxFiles : 1000;
            var maxBytes = args.Length > 3 && long.TryParse(args[3], out var parsedMaxBytes) ? parsedMaxBytes : 4L * 1024 * 1024;
            var result = await AnalyzeTargetAsync(args[0], args[1], maxFiles, maxBytes);
            Console.Out.WriteLine(JsonSerializer.Serialize(result, JsonOptions));
            return 0;
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine($"CSHARP-X-RAY Roslyn: {exception.Message}");
            return 2;
        }
    }

    private static async Task<AnalysisResult> AnalyzeTargetAsync(string mode, string rawTarget, int maxFiles = 1000, long maxBytes = 4L * 1024 * 1024)
    {
        var target = Path.GetFullPath(rawTarget);
        var sourcePaths = mode == "analyze-file" ? [target] : DiscoverCsharpFiles(target, maxFiles, maxBytes);
        var trees = await Task.WhenAll(sourcePaths.Select(LoadSyntaxTreeAsync));
        var compilation = CSharpCompilation.Create(
            "CSharpXrayAnalysis",
            trees,
            TrustedPlatformReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
        return Analyze(compilation, sourcePaths, mode == "compile-project");
    }

    private static async Task RunMcpServerAsync()
    {
        string? line;
        while ((line = await Console.In.ReadLineAsync()) is not null)
        {
            if (string.IsNullOrWhiteSpace(line))
            {
                continue;
            }
            using var request = JsonDocument.Parse(line);
            var root = request.RootElement;
            if (!root.TryGetProperty("id", out var id))
            {
                continue;
            }
            var method = root.TryGetProperty("method", out var methodElement) ? methodElement.GetString() : null;
            object? result;
            try
            {
                result = method switch
                {
                    "initialize" => new
                    {
                        protocolVersion = "2024-11-05",
                        capabilities = new { tools = new { } },
                        serverInfo = new { name = "csharp-xray-roslyn", version = "0.2.1" }
                    },
                    "tools/list" => new { tools = McpTools() },
                    "tools/call" => await CallMcpToolAsync(root.GetProperty("params")),
                    _ => throw new InvalidOperationException($"Method not found: {method}")
                };
                WriteMcpResponse(id, result, null);
            }
            catch (Exception exception)
            {
                result = new
                {
                    isError = true,
                    content = new[] { new { type = "text", text = JsonSerializer.Serialize(new { code = "CSX_TOOL_ERROR", message = exception.Message }, JsonOptions) } }
                };
                WriteMcpResponse(id, result, null);
            }
        }
    }

    private static async Task<object> CallMcpToolAsync(JsonElement parameters)
    {
        var name = parameters.GetProperty("name").GetString();
        var arguments = parameters.TryGetProperty("arguments", out var argumentsElement) ? argumentsElement : default;
        var mode = name switch
        {
            "csx_scan" => "analyze-file",
            "csx_scan_project" => "analyze-project",
            "csx_compile_project" => "compile-project",
            _ => throw new InvalidOperationException($"Unknown tool: {name}")
        };
        var key = mode == "analyze-file" ? "filePath" : "rootDir";
        if (!arguments.TryGetProperty(key, out var targetElement) || string.IsNullOrWhiteSpace(targetElement.GetString()))
        {
            throw new ArgumentException($"{key} must be a non-empty string.");
        }
        var analysis = await AnalyzeTargetAsync(mode, targetElement.GetString()!);
        return new
        {
            content = new[] { new { type = "text", text = JsonSerializer.Serialize(analysis, JsonOptions) } }
        };
    }

    private static object[] McpTools() =>
    [
        new
        {
            name = "csx_scan",
            description = "Scan a C# file with Roslyn semantic analysis.",
            inputSchema = new { type = "object", required = new[] { "filePath" }, properties = new { filePath = new { type = "string" } } }
        },
        new
        {
            name = "csx_scan_project",
            description = "Scan a C# project with Roslyn semantic and DI analysis.",
            inputSchema = new { type = "object", required = new[] { "rootDir" }, properties = new { rootDir = new { type = "string" } } }
        },
        new
        {
            name = "csx_compile_project",
            description = "Return compiler errors from a Roslyn project compilation.",
            inputSchema = new { type = "object", required = new[] { "rootDir" }, properties = new { rootDir = new { type = "string" } } }
        }
    ];

    private static void WriteMcpResponse(JsonElement id, object? result, object? error)
    {
        var response = new Dictionary<string, object?> { ["jsonrpc"] = "2.0", ["id"] = id.Clone() };
        if (error is not null)
        {
            response["error"] = error;
        }
        else
        {
            response["result"] = result;
        }
        Console.Out.WriteLine(JsonSerializer.Serialize(response, McpJsonOptions));
    }

    private static AnalysisResult Analyze(CSharpCompilation compilation, IReadOnlyList<string> sourcePaths, bool compileOnly)
    {
        var files = new List<FileAnalysis>();
        var diagnostics = compilation.GetDiagnostics()
            .Where(diagnostic => diagnostic.Severity == DiagnosticSeverity.Error)
            .Select(ToCompilerDiagnostic)
            .ToList();

        if (!compileOnly)
        {
            foreach (var (tree, index) in compilation.SyntaxTrees.Select((tree, index) => (tree, index)))
            {
                var model = compilation.GetSemanticModel(tree, ignoreAccessibility: true);
                var root = tree.GetRoot();
                var source = root.ToFullString();
                var findings = new List<Finding>();
                findings.AddRange(AnalyzeSyncOverAsync(root, model, source));
                findings.AddRange(AnalyzeDisposableOwnership(root, model, source));
                findings.AddRange(AnalyzeTransactionBoundaries(root, model));
                files.Add(new FileAnalysis(sourcePaths[index], findings.OrderBy(item => item.Start).ToList(), ExtractRegistrations(root, model), ExtractClasses(root, model)));
            }
        }

        return new AnalysisResult("0.2.1", files, diagnostics);
    }

    private static IEnumerable<Finding> AnalyzeSyncOverAsync(SyntaxNode root, SemanticModel model, string source)
    {
        var waits = new List<(SyntaxNode Node, ExpressionSyntax Receiver)>();
        foreach (var member in root.DescendantNodes().OfType<MemberAccessExpressionSyntax>())
        {
            if (member.Name.Identifier.ValueText == "Result" && IsTaskLike(model.GetTypeInfo(member.Expression).Type))
            {
                waits.Add((member, member.Expression));
                continue;
            }
            if (member.Name.Identifier.ValueText == "Wait"
                && member.Parent is InvocationExpressionSyntax waitInvocation
                && waitInvocation.ArgumentList.Arguments.Count == 0
                && IsTaskLike(model.GetTypeInfo(member.Expression).Type))
            {
                waits.Add((waitInvocation, member.Expression));
                continue;
            }
            if (member.Name.Identifier.ValueText == "GetResult"
                && member.Parent is InvocationExpressionSyntax getResultInvocation
                && member.Expression is InvocationExpressionSyntax { Expression: MemberAccessExpressionSyntax { Name.Identifier.ValueText: "GetAwaiter" } getAwaiter })
            {
                if (IsTaskLike(model.GetTypeInfo(getAwaiter.Expression).Type))
                {
                    waits.Add((getResultInvocation, getAwaiter.Expression));
                }
            }
        }

        foreach (var (node, receiverExpression) in waits)
        {
            var receiver = receiverExpression.ToFullString().Trim();
            if (receiverExpression is InvocationExpressionSyntax invocation
                && invocation.Expression is MemberAccessExpressionSyntax invocationMember
                && invocationMember.Name.Identifier.ValueText == "FindAsync"
                && invocation.ArgumentList.Arguments.Count == 2)
            {
                receiver = $"{invocationMember.Expression.ToFullString().Trim()}.FindAsync(new object?[] {{ {invocation.ArgumentList.Arguments[0].ToFullString().Trim()} }}, {invocation.ArgumentList.Arguments[1].ToFullString().Trim()})";
            }

            var containingMethod = node.FirstAncestorOrSelf<MethodDeclarationSyntax>();
            var breaksPublicApi = containingMethod is not null
                && containingMethod.Modifiers.Any(modifier => modifier.IsKind(SyntaxKind.PublicKeyword))
                && !containingMethod.Modifiers.Any(modifier => modifier.IsKind(SyntaxKind.AsyncKeyword));
            yield return new Finding(
                "CS-001",
                "error",
                node.Span.Start,
                node.Span.End,
                "Sync-over-Async blocks an asynchronous operation.",
                "Await the asynchronous operation and promote the enclosing method or lambda to async.",
                breaksPublicApi ? null : new SourcePatch(node.Span.Start, node.Span.End, $"await {receiver}", "Replace synchronous wait with await"),
                null);
        }
    }

    private static IEnumerable<Finding> AnalyzeDisposableOwnership(SyntaxNode root, SemanticModel model, string source)
    {
        foreach (var creation in root.DescendantNodes().OfType<ObjectCreationExpressionSyntax>())
        {
            if (creation.Type is not IdentifierNameSyntax and not QualifiedNameSyntax and not GenericNameSyntax)
            {
                continue;
            }

            var declaredType = model.GetTypeInfo(creation).Type?.Name ?? creation.Type.ToString().Split('.').Last();
            if (!DisposableTypeNames.Contains(declaredType))
            {
                continue;
            }

            if (creation.Parent is not EqualsValueClauseSyntax { Parent: VariableDeclaratorSyntax declarator })
            {
                continue;
            }

            var symbol = model.GetDeclaredSymbol(declarator) as ILocalSymbol;
            if (symbol is null)
            {
                continue;
            }

            var scope = declarator.FirstAncestorOrSelf<MemberDeclarationSyntax>() ?? root;
            var references = scope.DescendantNodes().OfType<IdentifierNameSyntax>()
                .Where(identifier => SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(identifier).Symbol, symbol))
                .ToList();
            var explicitlyDisposed = references.Any(identifier => identifier.Parent is MemberAccessExpressionSyntax member
                && member.Name.Identifier.ValueText is "Dispose" or "DisposeAsync");
            var usingDeclaration = (declarator.Parent?.Parent is LocalDeclarationStatementSyntax local && local.UsingKeyword != default)
                || declarator.FirstAncestorOrSelf<UsingStatementSyntax>() is not null;
            var ownershipEscapes = references.Any(identifier => identifier.FirstAncestorOrSelf<ReturnStatementSyntax>() is not null
                || identifier.Parent is ArgumentSyntax
                || identifier.FirstAncestorOrSelf<AssignmentExpressionSyntax>() is { Parent: not ExpressionStatementSyntax });
            if (explicitlyDisposed || usingDeclaration)
            {
                continue;
            }

            var declarationStart = declarator.Parent!.Span.Start;
            yield return new Finding(
                "CS-006",
                "warning",
                declarationStart,
                creation.Span.End,
                $"{declaredType} is created without a using declaration.",
                "Dispose the resource with a using declaration, or transfer ownership intentionally.",
                ownershipEscapes ? null : new SourcePatch(declarationStart, declarationStart, "using ", "Add using declaration"),
                new Dictionary<string, string> { ["ownershipEscapes"] = ownershipEscapes.ToString().ToLowerInvariant() });
        }
    }

    private static IEnumerable<Finding> AnalyzeTransactionBoundaries(SyntaxNode root, SemanticModel model)
    {
        var scopes = root.DescendantNodes().Where(node => node is MethodDeclarationSyntax or LocalFunctionStatementSyntax or AnonymousFunctionExpressionSyntax).ToList();
        foreach (var scope in scopes)
        {
            var saves = scope.DescendantNodes().OfType<InvocationExpressionSyntax>()
                .Where(invocation => IsDirectlyInsideScope(invocation, scope))
                .Where(invocation => invocation.Expression is MemberAccessExpressionSyntax member && member.Name.Identifier.ValueText == "SaveChangesAsync")
                .ToList();
            if (saves.Count < 2)
            {
                continue;
            }
            var hasTransaction = scope.DescendantNodes().OfType<InvocationExpressionSyntax>()
                .Where(invocation => IsDirectlyInsideScope(invocation, scope))
                .Any(invocation => invocation.Expression is MemberAccessExpressionSyntax member && member.Name.Identifier.ValueText is "BeginTransaction" or "BeginTransactionAsync")
                || HasTransactionalWrapper(scope, model);
            if (hasTransaction)
            {
                continue;
            }
            var name = scope switch
            {
                MethodDeclarationSyntax method => method.Identifier.ValueText,
                LocalFunctionStatementSyntax local => local.Identifier.ValueText,
                _ => "handler"
            };
            yield return new Finding(
                "CS-011",
                "warning",
                scope.Span.Start,
                scope.Span.Start + Math.Min(scope.Span.Length, name.Length),
                $"{name} calls SaveChangesAsync() {saves.Count} times without an explicit transaction.",
                "Wrap the complete update in BeginTransactionAsync() and commit only after all writes succeed.",
                null,
                null);
        }
    }

    private static bool HasTransactionalWrapper(SyntaxNode scope, SemanticModel model)
    {
        if (scope is not AnonymousFunctionExpressionSyntax)
        {
            return false;
        }
        var invocation = scope.FirstAncestorOrSelf<InvocationExpressionSyntax>();
        if (invocation?.Expression is not MemberAccessExpressionSyntax member
            || member.Name.Identifier.ValueText is not ("RunAsync" or "ExecuteInTransactionAsync" or "InTransactionAsync"))
        {
            return false;
        }
        var receiverType = model.GetTypeInfo(member.Expression).Type;
        return receiverType?.Name.Contains("Coordinator", StringComparison.OrdinalIgnoreCase) == true
            || receiverType?.Name.Contains("UnitOfWork", StringComparison.OrdinalIgnoreCase) == true
            || member.Name.Identifier.ValueText is "ExecuteInTransactionAsync" or "InTransactionAsync";
    }

    private static bool IsDirectlyInsideScope(SyntaxNode node, SyntaxNode scope)
    {
        var ancestor = node.Ancestors().TakeWhile(item => item != scope)
            .FirstOrDefault(item => item is MethodDeclarationSyntax or LocalFunctionStatementSyntax or AnonymousFunctionExpressionSyntax);
        return ancestor is null;
    }

    private static IReadOnlyList<DiRegistration> ExtractRegistrations(SyntaxNode root, SemanticModel model)
    {
        var registrations = new List<DiRegistration>();
        foreach (var invocation in root.DescendantNodes().OfType<InvocationExpressionSyntax>())
        {
            var methodName = invocation.Expression switch
            {
                MemberAccessExpressionSyntax member => member.Name,
                MemberBindingExpressionSyntax binding => binding.Name,
                _ => null
            };
            if (methodName is null)
            {
                continue;
            }

            var name = methodName.Identifier.ValueText;
            var lifetime = name.Contains("Singleton", StringComparison.Ordinal) ? "Singleton"
                : name.Contains("Scoped", StringComparison.Ordinal) || name.Contains("DbContext", StringComparison.Ordinal) ? "Scoped"
                : name.Contains("Transient", StringComparison.Ordinal) ? "Transient"
                : null;
            if (lifetime is null && name is not ("Add" or "TryAdd"))
            {
                continue;
            }

            string? serviceType = null;
            string? implementationType = null;
            if (methodName is GenericNameSyntax generic)
            {
                var typeArguments = generic.TypeArgumentList.Arguments;
                if (typeArguments.Count > 0)
                {
                    serviceType = NormalizeType(TypeDisplay(model, typeArguments[0]));
                    implementationType = NormalizeType(typeArguments.Count > 1 ? TypeDisplay(model, typeArguments[1]) : serviceType);
                }
            }
            else if (invocation.ArgumentList.Arguments.Count > 0)
            {
                var argumentType = model.GetTypeInfo(invocation.ArgumentList.Arguments[0].Expression).Type;
                if (argumentType is not null)
                {
                    serviceType = NormalizeType(argumentType.ToDisplayString());
                    implementationType = serviceType;
                }
            }

            if (serviceType is not null && implementationType is not null && lifetime is not null)
            {
                registrations.Add(new DiRegistration(serviceType, implementationType, lifetime, invocation.GetLocation().GetLineSpan().StartLinePosition.Line + 1));
            }
        }
        return registrations;
    }

    private static IReadOnlyList<ClassNode> ExtractClasses(SyntaxNode root, SemanticModel model)
    {
        var classes = new List<ClassNode>();
        foreach (var declaration in root.DescendantNodes().OfType<TypeDeclarationSyntax>().Where(node => node is ClassDeclarationSyntax or RecordDeclarationSyntax))
        {
            var symbol = model.GetDeclaredSymbol(declaration) as INamedTypeSymbol;
            if (symbol is null)
            {
                continue;
            }

            var parameters = declaration.DescendantNodes().OfType<ConstructorDeclarationSyntax>()
                .SelectMany(constructor => constructor.ParameterList.Parameters)
                .Select(parameter => ToParameter(parameter, model))
                .ToList();
            if (declaration is ClassDeclarationSyntax { ParameterList.Parameters: var primaryParameters })
            {
                parameters.AddRange(primaryParameters.Select(parameter => ToParameter(parameter, model)));
            }

            var interfaces = symbol.Interfaces.Select(item => NormalizeType(item.ToDisplayString())).ToList();
            classes.Add(new ClassNode(symbol.Name, interfaces, parameters, declaration.GetLocation().GetLineSpan().StartLinePosition.Line + 1, declaration.Span.Start));
        }
        return classes;
    }

    private static ParameterNode ToParameter(ParameterSyntax parameter, SemanticModel model)
    {
        var symbol = model.GetDeclaredSymbol(parameter);
        return new ParameterNode(
            NormalizeType(symbol?.Type.ToDisplayString() ?? parameter.Type?.ToString() ?? string.Empty),
            parameter.Identifier.ValueText,
            parameter.GetLocation().GetLineSpan().StartLinePosition.Line + 1,
            parameter.Span.Start);
    }

    private static string TypeDisplay(SemanticModel model, TypeSyntax syntax)
        => model.GetTypeInfo(syntax).Type?.ToDisplayString() ?? syntax.ToString();

    private static bool IsTaskLike(ITypeSymbol? type)
    {
        if (type is null)
        {
            return false;
        }
        return type.Name is "Task" or "ValueTask"
            && type.ContainingNamespace.ToDisplayString() is "System.Threading.Tasks";
    }

    private static string NormalizeType(string type)
    {
        var text = type.TrimEnd('?');
        var angle = text.IndexOf('<');
        if (angle >= 0)
        {
            text = text[..angle];
        }
        return text.Split('.').Last();
    }

    private static async Task<SyntaxTree> LoadSyntaxTreeAsync(string path)
    {
        var content = await File.ReadAllTextAsync(path, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        var text = SourceText.From(content, Encoding.UTF8);
        return CSharpSyntaxTree.ParseText(text, new CSharpParseOptions(LanguageVersion.Preview), path);
    }

    private static IReadOnlyList<string> DiscoverCsharpFiles(string root, int maxFiles, long maxBytes)
    {
        var files = new List<string>();
        var pending = new Stack<string>();
        pending.Push(root);
        while (pending.Count > 0 && files.Count < maxFiles)
        {
            var current = pending.Pop();
            foreach (var file in Directory.EnumerateFiles(current, "*.cs", SearchOption.TopDirectoryOnly))
            {
                var information = new FileInfo(file);
                if (information.Length <= maxBytes)
                {
                    files.Add(Path.GetFullPath(file));
                    if (files.Count >= maxFiles)
                    {
                        break;
                    }
                }
            }
            foreach (var directory in Directory.EnumerateDirectories(current, "*", SearchOption.TopDirectoryOnly))
            {
                var information = new DirectoryInfo(directory);
                if (!IgnoredDirectories.Contains(information.Name)
                    && !information.Attributes.HasFlag(FileAttributes.ReparsePoint))
                {
                    pending.Push(directory);
                }
            }
        }
        return files.Order(StringComparer.Ordinal).ToList();
    }

    private static IEnumerable<MetadataReference> TrustedPlatformReferences()
    {
        var trusted = (AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") as string)?.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            ?? throw new InvalidOperationException("TRUSTED_PLATFORM_ASSEMBLIES is unavailable.");
        return trusted.Distinct(StringComparer.OrdinalIgnoreCase).Select(path => MetadataReference.CreateFromFile(path));
    }

    private static CompilerDiagnostic ToCompilerDiagnostic(Diagnostic diagnostic)
    {
        var location = diagnostic.Location.GetLineSpan();
        return new CompilerDiagnostic(
            diagnostic.Id,
            diagnostic.Severity.ToString().ToLowerInvariant(),
            diagnostic.GetMessage(),
            location.Path,
            location.StartLinePosition.Line + 1,
            location.StartLinePosition.Character + 1);
    }
}

internal sealed record AnalysisResult(string Version, IReadOnlyList<FileAnalysis> Files, IReadOnlyList<CompilerDiagnostic> Diagnostics);
internal sealed record FileAnalysis(string FilePath, IReadOnlyList<Finding> Findings, IReadOnlyList<DiRegistration> Registrations, IReadOnlyList<ClassNode> Classes);
internal sealed record Finding(string Code, string Severity, int Start, int End, string Message, string RemediationHint, SourcePatch? SuggestedPatch, IReadOnlyDictionary<string, string>? Evidence);
internal sealed record SourcePatch(int Start, int End, string Replacement, string Description);
internal sealed record DiRegistration(string ServiceType, string ImplementationType, string Lifetime, int Line);
internal sealed record ClassNode(string Name, IReadOnlyList<string> Interfaces, IReadOnlyList<ParameterNode> ConstructorParameters, int Line, int Offset);
internal sealed record ParameterNode(string Type, string Name, int Line, int Offset);
internal sealed record CompilerDiagnostic(string Id, string Severity, string Message, string FilePath, int Line, int Column);
