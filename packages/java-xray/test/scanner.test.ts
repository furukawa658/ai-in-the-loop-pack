import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { repairJava } from "../src/repair.js";
import { scanJava } from "../src/scanner.js";

async function fixture(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "java-xray-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function codes(result: Awaited<ReturnType<typeof scanJava>>): string[] {
  return result.anomalies.map((anomaly) => anomaly.code);
}

test("accepts a stateless Java 21 Spring service", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "OrderService.java");
  await writeFile(target, `
package com.example.order;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.format.DateTimeFormatter;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class OrderService {
  private final OrderRepository orderRepository;
  private static final DateTimeFormatter FORMATTER = DateTimeFormatter.ISO_LOCAL_DATE;
  public OrderService(OrderRepository orderRepository) { this.orderRepository = orderRepository; }
  @Transactional
  public List<Order> findOrders(List<Long> ids) { return orderRepository.findAllById(ids); }
  public long count(Path path) throws Exception { try (var lines = Files.lines(path)) { return lines.count(); } }
}
`, "utf8");
  const result = await scanJava(target);
  assert.equal(result.summary.errorCount, 0);
  assert.equal(result.summary.warningCount, 0);
});

test("detects JAVA-001 through JAVA-006 in a single file", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "UnsafeService.java");
  await writeFile(target, `
package com.example.billing.application;
import java.io.FileInputStream;
import java.text.SimpleDateFormat;
import java.util.Optional;
import jakarta.persistence.Entity;
import jakarta.persistence.OneToMany;
import lombok.Data;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class UnsafeService {
  private String requestState;
  private final SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd");
  public void process() throws Exception {
    var in = new FileInputStream("input.bin");
    try { callRemote(); } catch (Exception e) {}
    orderRepository.findById(1L);
    saveInternal();
  }
  @Transactional
  private void saveInternal() {}
  public String optional(Optional<String> value) { return value.get(); }
}
@Entity
@Data
class AccountEntity {
  private String passwordHash;
  @OneToMany
  private java.util.List<String> roles;
}
`, "utf8");
  const result = await scanJava(target);
  for (let rule = 1; rule <= 6; rule += 1) {
    const id = `JAVA-00${rule}`;
    assert.ok(codes(result).includes(id), `missing ${id}`);
  }
});

test("repairs cause preservation, Optional.get, and Lombok exclusions", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "AccountEntity.java");
  await writeFile(target, `
package com.example.account;
import java.util.Optional;
import jakarta.persistence.Entity;
import jakarta.persistence.OneToMany;
import lombok.Data;

@Entity
@Data
public class AccountEntity {
  private String passwordHash;
  @OneToMany
  private java.util.List<String> roles;
  public String read(Optional<String> value) {
    try { call(); } catch (Exception ex) { throw new RuntimeException("failed"); }
    return value.get();
  }
  private void call() {}
}
`, "utf8");
  const result = await repairJava(target);
  const source = await readFile(target, "utf8");
  assert.equal(result.rolledBack, false);
  assert.equal(result.modified, true);
  assert.match(source, /throw new RuntimeException\("failed", ex\);/);
  assert.match(source, /value\.orElseThrow\(\)/);
  assert.match(source, /import lombok\.ToString;/);
  assert.equal((source.match(/@ToString\.Exclude/g) ?? []).length, 2);
  assert.equal(result.after.anomalies.filter((item) => item.code === "JAVA-006" && item.message.includes("exposes")).length, 0);
});

test("detects layer violations and package cycles across a directory", async (t) => {
  const root = await fixture(t);
  const order = path.join(root, "src", "main", "java", "com", "example", "order");
  const billing = path.join(root, "src", "main", "java", "com", "example", "billing");
  const web = path.join(root, "src", "main", "java", "com", "example", "web");
  await Promise.all([mkdir(order, { recursive: true }), mkdir(billing, { recursive: true }), mkdir(web, { recursive: true })]);
  await writeFile(path.join(order, "OrderEntity.java"), `
package com.example.order;
import com.example.billing.InvoiceService;
import jakarta.persistence.Entity;
@Entity
public class OrderEntity {}
`, "utf8");
  await writeFile(path.join(billing, "InvoiceService.java"), `
package com.example.billing;
import com.example.order.OrderEntity;
import org.springframework.stereotype.Service;
@Service
public class InvoiceService { public void bill(OrderEntity order) {} }
`, "utf8");
  await writeFile(path.join(web, "OrderController.java"), `
package com.example.web;
import com.example.order.OrderEntity;
import org.springframework.web.bind.annotation.RestController;
@RestController
public class OrderController {
  public OrderEntity find() { return new OrderEntity(); }
}
`, "utf8");
  const result = await scanJava(root);
  assert.equal(result.summary.targetCount, 3);
  assert.ok(result.anomalies.some((item) => item.code === "JAVA-007" && item.message.includes("Cyclic package dependency")));
  assert.ok(result.anomalies.some((item) => item.code === "JAVA-007" && item.message.includes("exposes @Entity")));
});

test("ignores rule examples in strings, comments, and text blocks", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "Examples.java");
  await writeFile(target, `
package com.example;
public class Examples {
  // new FileInputStream("comment.bin")
  String example = "new FileInputStream(\\"literal.bin\\")";
  String block = """
    Files.lines(Path.of("text-block.txt"))
    """;
  public Object query(Object manager, String name) {
    return manager.createQuery("select x from X x where x.name = '" + name + "'");
  }
}
`, "utf8");
  const result = await scanJava(target);
  assert.equal(result.anomalies.filter((item) => item.code === "JAVA-001").length, 0);
  assert.equal(result.anomalies.filter((item) => item.code === "JAVA-006" && item.message.includes("concatenation")).length, 1);
});

test("extracts Java 17 records and their methods", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, "Order.java");
  await writeFile(target, `
package com.example.order;
import org.springframework.stereotype.Component;
@Component
public record Order(Long id, String name) {
  public String label() { return name; }
}
`, "utf8");
  const result = await scanJava(target);
  assert.equal(result.summary.errorCount, 0);
  assert.equal(result.units[0]?.shapes[0]?.name, "Order");
  assert.equal(result.units[0]?.shapes[0]?.metrics?.fieldCount, 2);
  assert.equal(result.units[0]?.shapes[0]?.metrics?.methodCount, 1);
});

test("isolates parser failures and exposes truncated directory scans", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "Broken.java"), "public class Broken { void x( }", "utf8");
  await writeFile(path.join(root, "Valid.java"), "public class Valid {}", "utf8");
  const parsed = await scanJava(root);
  assert.equal(parsed.summary.targetCount, 2);
  assert.ok(parsed.anomalies.some((item) => item.code === "JAVA-000" && item.message.includes("could not be parsed")));
  const limited = await scanJava(root, { maxFiles: 1 });
  assert.equal(limited.summary.targetCount, 1);
  assert.ok(limited.anomalies.some((item) => item.code === "JAVA-000" && item.message.includes("truncated")));
  await assert.rejects(repairJava(root, { maxFiles: 1 }), /refuses to repair a directory after a truncated scan/);
});
