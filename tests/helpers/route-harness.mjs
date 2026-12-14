// Execute actual route handlers with dependency boundaries replaced. No HTTP
// listener, NextAuth service, application database or provider network is used.
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { guardStubFromDeps } from "./authz-harness.mjs";
import * as campaignConfigurationModule from "../../lib/outbound-dialer/configuration-authorization.mjs";
import * as adminWrite from "../../lib/users/admin-write.mjs";
import * as publicUserModule from "../../lib/users/public-user.mjs";
import * as mobilePagesModule from "../../lib/acd/mobile-monitor-pages.mjs";
import * as providerStatusModule from "../../lib/provider-http-status.mjs";
import * as scopeModule from "../../lib/authz/scope.mjs";
import * as flowInputs from "../../lib/flows/app-inputs.mjs";
import * as flowConfiguration from "../../lib/flows/configuration.mjs";
import * as processCatalog from "../../lib/processes/catalog.mjs";
import * as uiLocaleModule from "../../lib/i18n/locales.mjs";

// Platform default model returned by the AI operation runtime stub.
export const TEST_PLATFORM_MODEL = "test/platform-model";

export async function loadRoute(path, dependencies) {
  const source = await readFile(new URL(`../../${path}`, import.meta.url), "utf8");
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  const sharedPrompts = {};
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node)) continue;
    const specifier = node.moduleSpecifier.text;
    if (specifier.includes('/ai-operations/prompts/') || specifier === '@/lib/ai-operations/usage.mjs') {
      const url = specifier.startsWith('@/') ? new URL(`../../${specifier.slice(2)}`, import.meta.url) : new URL(specifier, new URL(`../../${path}`, import.meta.url));
      sharedPrompts[specifier] = await import(url);
    }
    const parts = [];
    if (node.importClause?.name) parts.push(`default: ${node.importClause.name.text}`);
    const bindings = node.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) parts.push(`${binding.propertyName?.text || binding.name.text}: ${binding.name.text}`);
    }
    const replacement = bindings && ts.isNamespaceImport(bindings)
      ? `const ${bindings.name.text} = deps[${JSON.stringify(specifier)}] || {};`
      : parts.length ? `const { ${parts.join(", ")} } = deps[${JSON.stringify(specifier)}] || {};` : "";
    edits.push({ start: node.getStart(ast), end: node.end, replacement });
  }
  let code = source;
  for (const edit of edits.reverse()) code = code.slice(0, edit.start) + edit.replacement + code.slice(edit.end);
  const key = `__route_test_${randomUUID()}`;
  const deps = {
    ...sharedPrompts,
    "@/lib/accounts/policy.mjs": await import("../../lib/accounts/policy.mjs"),
    "@/lib/accounts/onboarding.mjs": {
      ...(await import("../../lib/accounts/onboarding.mjs")),
      provisionAccount: async () => ({}),
    },
    "@/lib/mfa/verify.mjs": await import("../../lib/mfa/verify.mjs"),
    "@/lib/mfa/http.mjs": await import("../../lib/mfa/http.mjs"),
    "@/lib/mfa/service.mjs": {policyFor: async () => ({}),requireMfa:async()=>null},
    // AI configuration is a separate database boundary; operation tests inject real configuration.
    // The stub follows the runtime contract: explicit model, else the platform default.
    "@/lib/ai-operations/runtime.mjs": {
      prepareAiOperation: async (_id, body, options = {}) => ({ ...body, model: options.preferredModel || TEST_PLATFORM_MODEL }),
      operationModel: async (_id, preferred) => preferred || TEST_PLATFORM_MODEL,
      resolveOperationModel: async (_id, options = {}) => options.preferredModel ? { model: options.preferredModel, source: options.preferredSource || "workflow" } : { model: TEST_PLATFORM_MODEL, source: "default" },
      platformDefaultModel: async () => ({ model: TEST_PLATFORM_MODEL, source: "settings" }),
    },
    "next/server": { NextResponse: { json: (body, options = {}) => ({ body, status: options.status || 200 }) } },
    "@/lib/acd/mobile-monitor-pages.mjs": mobilePagesModule,
    "@/lib/provider-http-status.mjs": providerStatusModule,
    "./flows/configuration.mjs": flowConfiguration,
    "./flows/app-inputs.mjs": flowInputs,
    "./processes/catalog.mjs": processCatalog,
    "@/lib/i18n/locales.mjs": uiLocaleModule,
    "@/lib/users/public-user.mjs": publicUserModule,
    "@/lib/users/admin-write.mjs": adminWrite,
    "@/lib/outbound-dialer/configuration-authorization.mjs": campaignConfigurationModule,
    ...dependencies,
  };
  // Routes go through withPermission; unless a test provides its own guard,
  // derive one from the test's auth-server mock so existing tests keep working.
  if (!deps["@/lib/authz/guard"]) deps["@/lib/authz/guard"] = guardStubFromDeps(deps);
  // Scope helpers are pure (predicates and SQL builders); routes get the real module.
  if (!deps["@/lib/authz/scope.mjs"]) deps["@/lib/authz/scope.mjs"] = scopeModule;
  globalThis[key] = deps;
  const prefix = `const deps = globalThis[${JSON.stringify(key)}];
    const process = { env: deps.env || {} };
    const fetch = deps.fetch || (() => { throw new Error('Unexpected provider I/O'); });\n`;
  try {
    return await import(`data:text/javascript;base64,${Buffer.from(prefix + code).toString("base64")}`);
  } finally {
    delete globalThis[key];
  }
}
