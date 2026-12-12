import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createMistOrderRecords as createMistOrderRecordsFromCreation } from '../../../../server/src/shared/mistOrderCreation';
import {
  assertMistOrderApproved as assertMistOrderApprovedFromGovernance,
  assertMistOrderOpen as assertMistOrderOpenFromGovernance,
} from '../../../../server/src/shared/mistOrderGovernance';
import { getMistReviewTasks as getMistReviewTasksFromPure } from '../../../../server/src/shared/mistReviewTasks';
import {
  MIST_ORDER_CHECKLIST as MIST_ORDER_CHECKLIST_FROM_WORKSPACE,
  assertMistOrderApproved as assertMistOrderApprovedFromWorkspace,
  assertMistOrderOpen as assertMistOrderOpenFromWorkspace,
  createMistOrderRecords as createMistOrderRecordsFromWorkspace,
  getMistReviewTasks as getMistReviewTasksFromWorkspace,
  mistCommandPermission,
  mistPlaceholderImage as mistPlaceholderImageFromWorkspace,
} from '../../../../server/src/shared/mistWorkspace';
import {
  MIST_ORDER_CHECKLIST as MIST_ORDER_CHECKLIST_FROM_PURE,
  mistFinanceCommandPermission,
  mistPlaceholderImage as mistPlaceholderImageFromPure,
} from '../../../../server/src/shared/mistWorkspacePure';

const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..', '..', '..');
const FORBIDDEN_TARGET_RE = /(?:^|\/)(mistWorkspace|apiService)(?:\.[cm]?[jt]sx?)?$/;
const FORBIDDEN_CANONICAL_TARGETS = new Set([
  path.resolve(REPO_ROOT, 'server/src/shared/mistWorkspace.ts'),
  path.resolve(REPO_ROOT, 'services/apiService.ts'),
]);

export interface BundleBoundaryViolation {
  file: string;
  line: number;
  specifier: string;
  reason: string;
}

export interface ValueImportEdge {
  line: number;
  specifier: string;
  reason: string;
}

export interface TransitiveBundleBoundaryViolation {
  from: string;
  line: number;
  specifier: string;
  target: string;
  reason: string;
  chain: string[];
}

export interface TransitiveBoundaryScanResult {
  visitedFiles: string[];
  violations: TransitiveBundleBoundaryViolation[];
}

function isForbiddenSpecifier(specifier: string): boolean {
  return FORBIDDEN_TARGET_RE.test(specifier);
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * Extracts all runtime (value) module edges from a TS/TSX/JS/JSX source string:
 * static `import`, value `export ... from`, dynamic `import('...')`, and `require('...')`.
 * Pure `import type`, `export type`, type-only specifiers, and `import('...').Type` queries are ignored.
 */
export function extractValueImportEdges(source: string, filePath: string): ValueImportEdge[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const edges: ValueImportEdge[] = [];

  const record = (node: ts.Node, specifier: string, reason: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    edges.push({ line: line + 1, specifier, reason });
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (!clause) {
        record(node, specifier, 'side-effect value import');
      } else if (!clause.isTypeOnly) {
        const parts: string[] = [];
        if (clause.name) parts.push(`default:${clause.name.text}`);
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          parts.push(`* as ${clause.namedBindings.name.text}`);
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            if (!el.isTypeOnly) parts.push(el.propertyName ? el.propertyName.text : el.name.text);
          }
        }
        if (parts.length > 0) {
          record(node, specifier, `value import (${parts.join(', ')})`);
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      if (!node.isTypeOnly) {
        if (!node.exportClause) {
          record(node, specifier, 'wildcard value re-export');
        } else if (ts.isNamespaceExport(node.exportClause)) {
          record(node, specifier, `namespace value re-export (* as ${node.exportClause.name.text})`);
        } else if (ts.isNamedExports(node.exportClause)) {
          const valueSpecs = node.exportClause.elements.filter(el => !el.isTypeOnly);
          if (valueSpecs.length > 0) {
            record(
              node,
              specifier,
              `value re-export (${valueSpecs.map(el => (el.propertyName ? el.propertyName.text : el.name.text)).join(', ')})`,
            );
          }
        }
      }
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteralLike(firstArg)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          record(node, firstArg.text, 'dynamic runtime import()');
        } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          record(node, firstArg.text, 'require()');
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return edges;
}

/**
 * Parses a TypeScript/TSX source string and returns any direct runtime (value) imports,
 * re-exports, dynamic `import()`, or `require()` targeting `mistWorkspace` or `apiService`.
 * Pure `import type` / `export type` / `import('...').Type` references are allowed.
 */
export function findBundleBoundaryViolations(source: string, filePath: string): BundleBoundaryViolation[] {
  return extractValueImportEdges(source, filePath)
    .filter(edge => isForbiddenSpecifier(edge.specifier))
    .map(edge => ({
      file: filePath,
      line: edge.line,
      specifier: edge.specifier,
      reason: `${edge.reason} is forbidden`,
    }));
}

export function resolveLocalModulePath(
  fromFile: string,
  specifier: string,
  repoRoot = REPO_ROOT,
  fileExists: (candidate: string) => boolean = candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
): string | null {
  let base: string;
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier.startsWith('@/')) {
    base = path.resolve(repoRoot, specifier.slice(2));
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
    path.join(base, 'index.jsx'),
  ];
  if (/\.[cm]?jsx?$/.test(base)) {
    const stem = base.replace(/\.[cm]?jsx?$/, '');
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }

  for (const candidate of candidates) {
    if (fileExists(candidate)) return path.resolve(candidate);
  }
  return null;
}

/**
 * Walks the complete transitive runtime (value) import graph starting from `entryFiles`
 * (covering `dev-ui-preview/mist-atelier/app/`, `services/`, `server/src/shared/`, etc.)
 * and reports every reachable path that value-imports a forbidden module.
 */
export function scanTransitiveBundleBoundary(
  entryFiles: string[],
  options?: {
    repoRoot?: string;
    forbiddenTargets?: ReadonlySet<string>;
    readFile?: (filePath: string) => string;
    resolveModule?: (fromFile: string, specifier: string) => string | null;
  },
): TransitiveBoundaryScanResult {
  const repoRoot = options?.repoRoot ?? REPO_ROOT;
  const forbiddenTargets = options?.forbiddenTargets ?? FORBIDDEN_CANONICAL_TARGETS;
  const readFile = options?.readFile ?? ((filePath: string) => fs.readFileSync(filePath, 'utf8'));
  const resolveModule = options?.resolveModule ?? ((fromFile: string, specifier: string) => resolveLocalModulePath(fromFile, specifier, repoRoot));

  const visited = new Set<string>();
  const parent = new Map<string, string>();
  const queue: string[] = [];

  for (const rawEntry of entryFiles) {
    const entry = path.resolve(rawEntry);
    if (!visited.has(entry)) {
      visited.add(entry);
      queue.push(entry);
    }
  }

  const violations: TransitiveBundleBoundaryViolation[] = [];
  const toRel = (absPath: string) => path.relative(repoRoot, absPath).split(path.sep).join('/');

  const buildChain = (fromAbs: string, targetAbs: string): string[] => {
    const chain = [toRel(targetAbs)];
    let cur: string | undefined = fromAbs;
    while (cur) {
      chain.unshift(toRel(cur));
      cur = parent.get(cur);
    }
    return chain;
  };

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (forbiddenTargets.has(cur)) continue;
    if (!/\.[cm]?[jt]sx?$/.test(cur)) continue;
    const source = readFile(cur);
    for (const edge of extractValueImportEdges(source, cur)) {
      const resolved = resolveModule(cur, edge.specifier);
      if (!resolved) continue;
      if (resolved.includes(`${path.sep}node_modules${path.sep}`)) continue;

      if (forbiddenTargets.has(resolved)) {
        violations.push({
          from: toRel(cur),
          line: edge.line,
          specifier: edge.specifier,
          target: toRel(resolved),
          reason: edge.reason,
          chain: buildChain(cur, resolved),
        });
        continue;
      }

      if (!visited.has(resolved)) {
        visited.add(resolved);
        parent.set(resolved, cur);
        queue.push(resolved);
      }
    }
  }

  return {
    visitedFiles: [...visited].map(toRel).sort(),
    violations,
  };
}

export function formatTransitiveBoundaryViolations(violations: ReadonlyArray<TransitiveBundleBoundaryViolation>): string {
  if (violations.length === 0) return 'No transitive bundle boundary violations.';
  return [
    `Found ${violations.length} forbidden transitive value-import path(s) into mistWorkspace.ts / apiService.ts:`,
    ...violations.map(
      (v, index) =>
        `  ${index + 1}. ${v.chain.join(' -> ')}\n     at ${v.from}:${v.line} via "${v.specifier}" (${v.reason})`,
    ),
  ].join('\n');
}

function collectRuntimeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRuntimeFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

describe('Mist frontend bundle boundary guard', () => {
  it('forbids direct value imports of mistWorkspace or apiService across all non-test Mist app sources', () => {
    const files = collectRuntimeFiles(APP_ROOT);
    expect(files.length).toBeGreaterThan(50);
    const violations: BundleBoundaryViolation[] = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const rel = path.relative(APP_ROOT, file);
      violations.push(...findBundleBoundaryViolations(source, rel));
    }
    expect(violations).toEqual([]);
  });

  it('forbids transitive value imports of mistWorkspace.ts or apiService.ts across the entire Mist app closure (including server/src/shared)', () => {
    const files = collectRuntimeFiles(APP_ROOT);
    const result = scanTransitiveBundleBoundary(files);
    const sharedReachable = result.visitedFiles.filter(file => file.startsWith('server/src/shared/'));

    // Positive lower-bound sanity checks: ensure the walker truly traverses into server/src/shared
    expect(result.visitedFiles.length).toBeGreaterThan(files.length);
    expect(sharedReachable.length).toBeGreaterThan(50);
    expect(sharedReachable).toContain('server/src/shared/mistWorkspacePure.ts');

    expect(result.violations, formatTransitiveBoundaryViolations(result.violations)).toEqual([]);
  });

  it('catches multi-hop transitive value imports and prints the full violation chain while allowing type-only hops', () => {
    const virtualRoot = '/virtual-repo';
    const files: Record<string, string> = {
      '/virtual-repo/dev-ui-preview/mist-atelier/app/pages/Demo.tsx': [
        `import { a } from '../../../../server/src/shared/mistMidA';`,
        `import { ok } from '../../../../server/src/shared/mistTypeOnly';`,
        `export const view = [a, ok];`,
      ].join('\n'),
      '/virtual-repo/server/src/shared/mistMidA.ts': [
        `import { b } from './mistMidB';`,
        `export const a = b;`,
      ].join('\n'),
      '/virtual-repo/server/src/shared/mistMidB.ts': [
        `import { MistCommandError } from './mistWorkspace';`,
        `export const loadApi = () => import('../../../services/apiService');`,
        `export const b = MistCommandError;`,
      ].join('\n'),
      '/virtual-repo/server/src/shared/mistTypeOnly.ts': [
        `import type { MistState } from './mistWorkspace';`,
        `export type { MistCommand } from './mistWorkspace';`,
        `export type ApiShape = import('../../../services/apiService').CompanyExporterProfileValue;`,
        `export const ok = (s: MistState) => s;`,
      ].join('\n'),
      '/virtual-repo/server/src/shared/mistWorkspace.ts': `export class MistCommandError extends Error {}`,
      '/virtual-repo/services/apiService.ts': `export const apiService = {};`,
    };
    const forbidden = new Set([
      '/virtual-repo/server/src/shared/mistWorkspace.ts',
      '/virtual-repo/services/apiService.ts',
    ]);

    const res = scanTransitiveBundleBoundary(['/virtual-repo/dev-ui-preview/mist-atelier/app/pages/Demo.tsx'], {
      repoRoot: virtualRoot,
      forbiddenTargets: forbidden,
      readFile: filePath => files[filePath] ?? '',
      resolveModule: (fromFile, specifier) =>
        resolveLocalModulePath(fromFile, specifier, virtualRoot, candidate => Object.prototype.hasOwnProperty.call(files, candidate)),
    });

    expect(res.violations).toHaveLength(2);
    expect(res.violations[0].chain).toEqual([
      'dev-ui-preview/mist-atelier/app/pages/Demo.tsx',
      'server/src/shared/mistMidA.ts',
      'server/src/shared/mistMidB.ts',
      'server/src/shared/mistWorkspace.ts',
    ]);
    expect(res.violations[1].chain).toEqual([
      'dev-ui-preview/mist-atelier/app/pages/Demo.tsx',
      'server/src/shared/mistMidA.ts',
      'server/src/shared/mistMidB.ts',
      'services/apiService.ts',
    ]);
    const formatted = formatTransitiveBoundaryViolations(res.violations);
    expect(formatted).toContain('mistMidA.ts -> server/src/shared/mistMidB.ts -> server/src/shared/mistWorkspace.ts');
    expect(formatted).toContain('services/apiService.ts');
  });

  it('catches value imports while allowing type-only imports and mistWorkspacePure', () => {
    const bad = [
      `import { mistCommandPermission } from '../../../../server/src/shared/mistWorkspace';`,
      `import { type MistState, lineAmount } from '../../../../server/src/shared/mistWorkspace';`,
      `import { apiService } from '../../../../services/apiService';`,
      `import '../../../../services/apiService';`,
      `export { mistCommandPermission } from '../../../../server/src/shared/mistWorkspace';`,
      `const load = () => import('../../../../services/apiService');`,
    ].join('\n');
    expect(findBundleBoundaryViolations(bad, 'sample.tsx')).toHaveLength(6);

    const good = [
      `import type { MistState, MistCommand } from '../../../../server/src/shared/mistWorkspace';`,
      `import type { CompanyExporterProfileValue } from '../../../../services/apiService';`,
      `import { lineAmount, mistFinanceCommandPermission } from '../../../../server/src/shared/mistWorkspacePure';`,
      `import { getMistReviewTasks } from '../../../../server/src/shared/mistReviewTasks';`,
      `import { getAuthHeaders } from '../../../../services/authHeaders';`,
      `type Receipt = import('../../../../server/src/shared/mistWorkspace').MistRunReceipt;`,
    ].join('\n');
    expect(findBundleBoundaryViolations(good, 'sample.tsx')).toEqual([]);
  });

  it('keeps mistFinanceCommandPermission 100% aligned with server mistCommandPermission', () => {
    const samples: Array<{ type: string; payload?: Record<string, unknown> }> = [
      { type: 'funding.assign' },
      { type: 'funding.release' },
      { type: 'payable.disposal.review' },
      { type: 'payable.disposal.reverse' },
      { type: 'payable.bill.classify' },
      { type: 'payable.bill.register' },
      { type: 'payable.bill.void' },
      { type: 'payable.bill.link' },
      { type: 'payable.plan.register' },
      { type: 'payable.plan.cancel' },
      { type: 'payable.payment.plan' },
      { type: 'payable.deduction.register' },
      { type: 'payable.deduction.reverse' },
      { type: 'payable.prepayment.transfer' },
      { type: 'payable.prepayment.refund' },
      { type: 'payable.prepayment.reverse' },
      { type: 'payable.request.submit' },
      { type: 'payable.request.cancel' },
      { type: 'payable.request.decide' },
      { type: 'payable.payment.backfill' },
      { type: 'payable.payment.register' },
      { type: 'payable.payment.allocate' },
      { type: 'payable.payment.reverse' },
      { type: 'payable.allocation.reverse' },
      { type: 'payable.purchase.cancel' },
      { type: 'payable.settlement.submit' },
      { type: 'payable.settlement.cancel' },
      { type: 'payable.settlement.confirm' },
      { type: 'payable.settlement.return' },
      { type: 'payable.settlement.reverse' },
      { type: 'rebate.rate.save' },
      { type: 'rebate.rate.void' },
      { type: 'rebate.claim.file' },
      { type: 'rebate.claim.approve' },
      { type: 'rebate.claim.receive' },
      { type: 'rebate.claim.reverseReceipt' },
      { type: 'rebate.claim.withdraw' },
      { type: 'finance.domesticInvoice.issue' },
      { type: 'fxrate.period.save' },
      { type: 'fxrate.period.void' },
      { type: 'fxrate.reval.post' },
      { type: 'fxrate.reval.void' },
      { type: 'opening.receivable.import' },
      { type: 'opening.receivable.void' },
      { type: 'opening.payable.import' },
      { type: 'finance.statement.generate' },
      { type: 'finance.period.close' },
      { type: 'finance.period.reopen' },
      { type: 'lc.receipt.link' },
      { type: 'lc.save' },
      { type: 'finance.receivable.confirm' },
      { type: 'finance.receivable.reject' },
      { type: 'finance.receivable.due' },
      { type: 'finance.importReceipts' },
      { type: 'finance.payment.save' },
      { type: 'finance.payment.reverse' },
      { type: 'finance.account.save' },
      { type: 'finance.account.assign' },
      { type: 'finance.account.close' },
      { type: 'finance.account.reopen' },
      { type: 'finance.fx.lock' },
      { type: 'finance.fx.settle' },
      { type: 'finance.fx.allocate' },
      { type: 'finance.fx.reverse' },
      { type: 'finance.advance.apply' },
      { type: 'finance.receivable.writeoff', payload: { kind: 'difference' } },
      { type: 'finance.receivable.writeoff', payload: { kind: 'badDebt' } },
      { type: 'finance.receivable.writeoff', payload: { kind: 'correction' } },
      { type: 'finance.receivable.writeoff.reverse' },
      { type: 'finance.reconcile' },
      { type: 'finance.acceptSuggestions' },
      { type: 'finance.allocation.reverse' },
      { type: 'finance.receivable.bankCharge' },
      { type: 'finance.receivable.bankCharge.reverse' },
    ];
    for (const cmd of samples) {
      expect(mistFinanceCommandPermission(cmd)).toBe(mistCommandPermission(cmd as never));
    }
    for (const badType of ['funding.unknown', 'payable.unknown', 'rebate.unknown', 'finance.domesticInvoice.unknown', 'fxrate.unknown', 'opening.unknown', 'finance.unknown']) {
      expect(() => mistFinanceCommandPermission({ type: badType })).toThrow();
      expect(() => mistCommandPermission({ type: badType } as never)).toThrow();
    }
  });

  it('re-exports exact shared implementations from mistWorkspace for 100% backward compatibility', () => {
    expect(getMistReviewTasksFromWorkspace).toBe(getMistReviewTasksFromPure);
    expect(mistPlaceholderImageFromWorkspace).toBe(mistPlaceholderImageFromPure);
    expect(MIST_ORDER_CHECKLIST_FROM_WORKSPACE).toBe(MIST_ORDER_CHECKLIST_FROM_PURE);
    expect(assertMistOrderApprovedFromWorkspace).toBe(assertMistOrderApprovedFromGovernance);
    expect(assertMistOrderOpenFromWorkspace).toBe(assertMistOrderOpenFromGovernance);
    expect(createMistOrderRecordsFromWorkspace).toBe(createMistOrderRecordsFromCreation);
  });
});
