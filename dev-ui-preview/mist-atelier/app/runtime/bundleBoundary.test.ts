import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { getMistReviewTasks as getMistReviewTasksFromPure } from '../../../../server/src/shared/mistReviewTasks';
import {
  getMistReviewTasks as getMistReviewTasksFromWorkspace,
  mistCommandPermission,
} from '../../../../server/src/shared/mistWorkspace';
import { mistFinanceCommandPermission } from '../../../../server/src/shared/mistWorkspacePure';

const APP_ROOT = path.resolve(__dirname, '..');
const FORBIDDEN_TARGET_RE = /(?:^|\/)(mistWorkspace|apiService)(?:\.[cm]?[jt]sx?)?$/;

export interface BundleBoundaryViolation {
  file: string;
  line: number;
  specifier: string;
  reason: string;
}

function isForbiddenSpecifier(specifier: string): boolean {
  return FORBIDDEN_TARGET_RE.test(specifier);
}

/**
 * Parses a TypeScript/TSX source string and returns any runtime (value) imports,
 * re-exports, dynamic `import()`, or `require()` targeting `mistWorkspace` or `apiService`.
 * Pure `import type` / `export type` / `import('...').Type` references are allowed.
 */
export function findBundleBoundaryViolations(source: string, filePath: string): BundleBoundaryViolation[] {
  const kind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
  const violations: BundleBoundaryViolation[] = [];

  const record = (node: ts.Node, specifier: string, reason: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push({ file: filePath, line: line + 1, specifier, reason });
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      if (isForbiddenSpecifier(specifier)) {
        const clause = node.importClause;
        if (!clause) {
          record(node, specifier, 'side-effect value import is forbidden');
        } else if (!clause.isTypeOnly) {
          if (clause.name) {
            record(node, specifier, 'default value import is forbidden');
          } else if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
            record(node, specifier, 'namespace value import is forbidden');
          } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            const valueSpecs = clause.namedBindings.elements.filter(el => !el.isTypeOnly);
            if (valueSpecs.length > 0) {
              record(node, specifier, `value import (${valueSpecs.map(el => el.name.text).join(', ')}) is forbidden`);
            }
          }
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      if (isForbiddenSpecifier(specifier) && !node.isTypeOnly) {
        if (!node.exportClause) {
          record(node, specifier, 'wildcard value re-export is forbidden');
        } else if (ts.isNamespaceExport(node.exportClause)) {
          record(node, specifier, 'namespace value re-export is forbidden');
        } else if (ts.isNamedExports(node.exportClause)) {
          const valueSpecs = node.exportClause.elements.filter(el => !el.isTypeOnly);
          if (valueSpecs.length > 0) {
            record(node, specifier, `value re-export (${valueSpecs.map(el => el.name.text).join(', ')}) is forbidden`);
          }
        }
      }
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteralLike(firstArg) && isForbiddenSpecifier(firstArg.text)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          record(node, firstArg.text, 'dynamic runtime import() is forbidden');
        } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          record(node, firstArg.text, 'require() is forbidden');
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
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
  it('forbids value imports of mistWorkspace or apiService across all non-test Mist app sources', () => {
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

  it('re-exports the exact same getMistReviewTasks implementation from mistWorkspace', () => {
    expect(getMistReviewTasksFromWorkspace).toBe(getMistReviewTasksFromPure);
  });
});
