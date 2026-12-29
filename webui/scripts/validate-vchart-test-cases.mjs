// Validate all vchart test case JSON files against VChart 2.x spec rules.
// Run: node webui/scripts/validate-vchart-test-cases.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
const casesDir = join(__dir, 'vchart-test-cases');

const files = readdirSync(casesDir).filter(f => f.endsWith('.json')).sort();
console.log(`Found ${files.length} test case files\n`);

// VChart 2.x ChartTypeEnum — all 29 registered types
const VALID_TYPES = new Set([
  'common', 'area', 'line', 'bar', 'histogram', 'rangeColumn', 'rangeArea',
  'map', 'pie', 'radar', 'rose', 'scatter', 'circularProgress', 'linearProgress',
  'wordCloud', 'funnel', 'waterfall', 'boxPlot', 'gauge', 'sankey', 'treemap',
  'sunburst', 'circlePacking', 'heatmap', 'correlation', 'liquid', 'venn', 'mosaic',
]);

// Field requirements by coordinate system category
// Note: liquid and gauge are special — they use percent/indicator, not xField/categoryField
const CARTESIAN = new Set(['bar','line','area','scatter','histogram','heatmap','boxPlot','waterfall','rangeColumn','rangeArea','mosaic']);
const POLAR = new Set(['pie','rose','radar']);
const SPECIAL = new Set(['liquid', 'gauge', 'circularProgress', 'linearProgress']);
const HIERARCHICAL = new Set(['treemap','sunburst','circlePacking']);

let pass = 0, fail = 0;
const errors = [];

for (const file of files) {
  const type = file.replace('.json', '');
  const filePath = join(casesDir, file);
  const issues = [];

  // 1. Valid JSON
  let spec;
  try {
    spec = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (e) {
    issues.push(`JSON parse error: ${e.message.slice(0, 80)}`);
  }

  if (spec) {
    // 2. type field matches filename and is a valid ChartTypeEnum
    if (spec.type !== type) issues.push(`type "${spec.type}" != filename "${type}"`);
    if (!VALID_TYPES.has(spec.type)) issues.push(`unknown chart type: "${spec.type}"`);

    // 3. data must exist and use dataset form
    if (!Array.isArray(spec.data)) {
      issues.push('missing or non-array "data"');
    } else {
      const first = spec.data[0];
      if (!first || !first.id || !Array.isArray(first.values)) {
        issues.push('data is not in dataset form [{"id":"d0","values":[...]}]');
      }
    }

    // 4. Category-specific field checks (skip special charts that don't use these fields)
    if (!SPECIAL.has(type)) {
      if (CARTESIAN.has(type) && !spec.xField && !spec.categoryField) {
        issues.push('Cartesian chart missing xField/categoryField');
      }
      if (POLAR.has(type) && !spec.categoryField && !spec.xField) {
        issues.push('Polar chart missing categoryField/xField');
      }
    }

    // 5. No forbidden JS-only fields
    const raw = JSON.stringify(spec);
    if (raw.includes('formatMethod')) issues.push('contains formatMethod (JS function, not JSON-safe)');
    if (raw.includes('"content"') && spec.title && spec.title.content) {
      issues.push('title uses "content" instead of "text"');
    }

    // 6. title.text not title.content
    if (spec.title && spec.title.content && !spec.title.text) {
      issues.push('title.content should be title.text');
    }
  }

  if (issues.length === 0) {
    pass++;
    console.log(`  ✓ ${type}`);
  } else {
    fail++;
    console.log(`  ✗ ${type}: ${issues.join('; ')}`);
    errors.push({ type, issues });
  }
}

console.log(`\nResult: ${pass}/${pass + fail} passed`);
if (fail > 0) {
  console.log('\nFailed cases:');
  for (const e of errors) console.log(`  ${e.type}: ${e.issues.join('; ')}`);
  process.exit(1);
} else {
  console.log('ALL TEST CASES PASS');
}