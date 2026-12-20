import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readLessonCatalog } from './manual-catalog.mjs';
import { ROLE_MANUAL_ORDER, readTextSops } from './manual-sop.mjs';
import {
  CHAPTER_LESSONS,
  CHAPTER_SHOWCASE_META,
  RESERVED_LESSON_IDS,
  ROLE_VISUAL_CONFIG,
  SOP_LESSONS,
  getChapterLessonRows,
  getChapterShowcaseMeta,
  getRoleVisualData,
  getSopLessonRows,
  resolveLessonRows,
} from './manual-embeds.mjs';

const WIKI = fileURLToPath(new URL('../wiki', import.meta.url));
const catalog = readLessonCatalog({ git: false });
const existingIds = new Set(catalog.lessons.map(row => row.id));
const knownIds = new Set([...existingIds, ...RESERVED_LESSON_IDS]);

describe('manual-embeds declarative mapping & handoff topology', () => {
  it('covers all 6 real roles with valid handoff flows, deduplicated lessons, and strict role-permission boundaries', () => {
    expect(Object.keys(ROLE_VISUAL_CONFIG)).toEqual(ROLE_MANUAL_ORDER);
    expect(ROLE_MANUAL_ORDER).toEqual(['sales', 'sales_manager', 'qc', 'logistics', 'finance', 'admin']);
    const validRoleKeys = new Set(ROLE_MANUAL_ORDER);

    for (const roleKey of ROLE_MANUAL_ORDER) {
      const config = ROLE_VISUAL_CONFIG[roleKey];
      expect(config.flow.upstream.length).toBeGreaterThanOrEqual(2);
      expect(config.flow.current.actions.length).toBeGreaterThanOrEqual(3);
      expect(config.flow.downstream.length).toBeGreaterThanOrEqual(2);
      for (const node of [...config.flow.upstream, ...config.flow.downstream]) {
        expect(validRoleKeys.has(node.roleKey), `${roleKey} invalid flow link ${node.roleKey}`).toBe(true);
      }

      // No duplicate lesson IDs and no typo IDs outside catalog + reserved list.
      expect(new Set(config.lessons).size, `${roleKey} has duplicate lesson IDs`).toBe(config.lessons.length);
      for (const id of config.lessons) {
        expect(knownIds.has(id), `${roleKey} references unknown lesson ${id}`).toBe(true);
      }

      const data = getRoleVisualData(roleKey, catalog.lessons);
      expect(data.galleryLessons.length, `${roleKey} live gallery lessons`).toBeGreaterThanOrEqual(2);
      expect(data.showcaseLessons.length, `${roleKey} live showcase lessons`).toBeGreaterThanOrEqual(1);
      expect(data.showcaseLessons.length).toBeLessThanOrEqual(config.showcaseLimit || 4);
    }

    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-shipping-plan-create');
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-xiaozhu-ui-copilot');
    expect(ROLE_VISUAL_CONFIG.sales_manager.lessons).toEqual([
      'tutorial-approvals-center',
      'tutorial-manager-inline-handwritten-approve',
      'tutorial-quote-approve',
      'tutorial-quote-return-resubmit',
      'tutorial-order-approve',
      'tutorial-order-change',
      'tutorial-order-cancel',
      'tutorial-purchase-approve',
      'tutorial-purchase-fabric',
      'tutorial-payment-approve',
      'tutorial-supplier-rate',
      'tutorial-order-overship',
      'tutorial-purchase-cmt',
      'tutorial-purchase-cancel',
      'tutorial-team-nudge',
      'tutorial-risk-lifecycle',
      'tutorial-receive-return',
      'tutorial-season-crm',
      'tutorial-season-ops',
      'tutorial-internal-and-transfer',
      'tutorial-dashboard-and-datacenter',
      'tutorial-product-archive-ops',
      'tutorial-marketing-ops',
    ]);
    expect(ROLE_VISUAL_CONFIG.qc.lessons).toEqual([
      'tutorial-qc-dev-sample-review',
      'tutorial-iqc-incoming-release',
      'tutorial-pps-report',
      'tutorial-qc-patrol-workbench',
      'tutorial-qc-bulk-final-inspection',
      'tutorial-qc-nok',
    ]);
    expect(ROLE_VISUAL_CONFIG.logistics.lessons).toEqual([
      'tutorial-logistics-shipment-accept-pack',
      'tutorial-shipment-docs-issue',
      'tutorial-logistics-customs-depart',
      'tutorial-lc-present-reconcile',
      'tutorial-shipping-plan-create',
      'tutorial-domestic-trade-order-shipment',
    ]);
    expect(ROLE_VISUAL_CONFIG.logistics.lessons).not.toContain('tutorial-shipment-handover-submit');
    expect(ROLE_VISUAL_CONFIG.logistics.lessons).not.toContain('tutorial-production-complete');
    expect(ROLE_VISUAL_CONFIG.logistics.lessons).not.toContain('tutorial-order-lines');
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-order-manual-create');
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-shipment-handover-submit');
    expect(ROLE_VISUAL_CONFIG.sales.lessons).not.toContain('tutorial-logistics-shipment-accept-pack');
    expect(ROLE_VISUAL_CONFIG.sales.lessons).not.toContain('tutorial-logistics-customs-depart');
    expect(ROLE_VISUAL_CONFIG.finance.lessons).toContain('tutorial-finance-ci-confirm-reconcile');
    expect(ROLE_VISUAL_CONFIG.admin.lessons).toContain('tutorial-admin-org-accounts-auth');
    expect(getChapterShowcaseMeta('45-内部面料发料与点收').kicker).toBe('本章节实操演示');
    expect(getChapterShowcaseMeta('75-风险合规与售后索赔').kicker).toBe('本章节实操演示');
    expect(getChapterShowcaseMeta('49-邮件与业务往来').kicker).toBe('本章节实操演示');
    expect(Object.keys(CHAPTER_SHOWCASE_META).length).toBe(0);
  });

  it('covers every wiki/pages/*.md chapter and every wiki/sop/*.md with at least 1-4 live animations (zero text walls)', () => {
    const pageSlugs = fs
      .readdirSync(path.join(WIKI, 'pages'))
      .filter(file => file.endsWith('.md'))
      .map(file => file.replace(/\.md$/, ''))
      .sort();
    expect(pageSlugs.length).toBeGreaterThanOrEqual(21);

    for (const slug of pageSlugs) {
      const declared = CHAPTER_LESSONS[slug];
      expect(Array.isArray(declared), `CHAPTER_LESSONS missing ${slug}`).toBe(true);
      expect(new Set(declared).size, `${slug} has duplicate lesson IDs`).toBe(declared.length);
      for (const id of declared) {
        expect(knownIds.has(id), `${slug} references unknown lesson ${id}`).toBe(true);
      }
      const resolved = getChapterLessonRows(slug, catalog.lessons, { limit: 4 });
      expect(resolved.length, `${slug} must resolve at least 1 live lesson`).toBeGreaterThanOrEqual(1);
      expect(resolved.length).toBeLessThanOrEqual(4);
    }

    const sops = readTextSops(WIKI);
    expect(sops).toHaveLength(5);
    for (const sop of sops) {
      const declared = SOP_LESSONS[sop.name];
      expect(Array.isArray(declared), `SOP_LESSONS missing ${sop.name}`).toBe(true);
      expect(new Set(declared).size, `${sop.name} has duplicate lesson IDs`).toBe(declared.length);
      for (const id of declared) {
        expect(knownIds.has(id), `${sop.name} references unknown lesson ${id}`).toBe(true);
      }
      const resolved = getSopLessonRows(sop.name, catalog.lessons, { limit: 4 });
      expect(resolved.length, `SOP ${sop.name} must resolve at least 1 live lesson`).toBeGreaterThanOrEqual(1);
      expect(resolved.length).toBeLessThanOrEqual(4);
    }
  });

  it('auto-activates all reserved new lesson IDs with top priority once merged into catalog', () => {
    expect(new Set(RESERVED_LESSON_IDS).size).toBe(RESERVED_LESSON_IDS.length);
    const sample = catalog.lessons[0];
    const synthetic = RESERVED_LESSON_IDS.map(id => ({
      ...sample,
      id,
      lesson: { ...sample.lesson, id, title: `新课-${id}` },
    }));
    const expanded = [...catalog.lessons, ...synthetic];

    // Every reserved ID must be referenced somewhere across roles/chapters/sops and auto-resolve when present.
    const allDeclared = new Set([
      ...Object.values(ROLE_VISUAL_CONFIG).flatMap(c => c.lessons),
      ...Object.values(CHAPTER_LESSONS).flat(),
      ...Object.values(SOP_LESSONS).flat(),
    ]);
    for (const id of RESERVED_LESSON_IDS) {
      expect(allDeclared.has(id), `reserved ID ${id} is never referenced`).toBe(true);
      expect(resolveLessonRows([id], expanded)).toHaveLength(1);
    }

    expect(getRoleVisualData('sales', expanded).showcaseLessons[0].id).toBe('tutorial-order-manual-create');
    expect(getRoleVisualData('logistics', expanded).showcaseLessons.map(r => r.id)).toEqual([
      'tutorial-logistics-shipment-accept-pack',
      'tutorial-shipment-docs-issue',
      'tutorial-logistics-customs-depart',
      'tutorial-lc-present-reconcile',
    ]);
    expect(getRoleVisualData('qc', expanded).showcaseLessons[0].id).toBe('tutorial-qc-dev-sample-review');
    expect(getRoleVisualData('finance', expanded).showcaseLessons[0].id).toBe('tutorial-finance-ci-confirm-reconcile');
    expect(getRoleVisualData('admin', expanded).showcaseLessons.map(r => r.id).slice(0, 2)).toEqual([
      'tutorial-company-profile-seals',
      'tutorial-admin-org-accounts-auth',
    ]);
    expect(getChapterLessonRows('71-定价试算与市场参考', expanded)[0].id).toBe('tutorial-fabric-costing-calc');
    expect(getChapterLessonRows('50-报价版本与订单变更', expanded)[0].id).toBe('tutorial-quote-create-submit');
    expect(getSopLessonRows('platform-ai', expanded)[0].id).toBe('tutorial-xiaozhu-ui-copilot');
  });

  it('contains zero internal permission codes and zero real customer/factory names', () => {
    const serialized = JSON.stringify({ ROLE_VISUAL_CONFIG, CHAPTER_LESSONS, SOP_LESSONS });
    expect(serialized).not.toMatch(/\b[a-z][a-z0-9_]*:[a-z][a-z0-9_]*\b/);
    expect(serialized).not.toMatch(/qingyu|青屿/i);
    // Ensure no internal colon-delimited permission tokens leak into flow text.
    const flowText = JSON.stringify(Object.values(ROLE_VISUAL_CONFIG).map(c => c.flow));
    expect(flowText).not.toMatch(/\b[a-z][a-z0-9_]*:[a-z][a-z0-9_]*\b/);
  });
});
