// 모노레포 clack-api-v4/contracts/platform/authoring-workspace.mjs에서 복사한 파일이다. 이 파일을 직접 수정하지 말고
// scripts/sync-vendor-types.mjs로 갱신한다.
/**
 * 고정된 템플릿 버전의 선언에서 제작 화면의 필드 소속을 계산한다.
 * 값은 옮기거나 복제하지 않는다. 필드 이름·템플릿 슬러그로 의미를 추측하지 않고,
 * 기존 출력 매핑과 지원하는 공통 규격, 명시한 작업공간 섹션만 해석한다.
 */
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const fieldRoot = expression => typeof expression === 'string' ? /^([a-z][a-z0-9_-]*)(?:\[\d+\])?$/.exec(expression)?.[1] ?? null : null;
const fieldTitle = (node, key) => [node?.['x-clack-label']?.ko, node?.['x-clack-i18n']?.ko?.title, node?.['x-clack-i18n']?.ko, node?.title].find(value => typeof value === 'string' && value.trim()) ?? key;
const categoryOf = manifest => manifest?.output?.discovery_category ?? manifest?.display?.category ?? null;
// 이전 등록 분류도 센터의 같은 카테고리 역할과 연결한다. 서버 콘텐츠 분류 정규화와 같은 의미다.
const roleCategory = manifest => ({ quiz: 'play', worldbuilding: 'play', agent_tool: 'play', gallery: 'illustration', story: 'text' })[categoryOf(manifest)] ?? categoryOf(manifest);
const commonSupported = manifest => manifest?.authoring?.common?.spec === 'clack.character.common' && manifest.authoring.common.spec_version === 1;

/** 필드가 여러 역할을 맡아도 한 입력으로만 소유한다. 역할 연결은 배열에 모두 남긴다. */
export function resolveAuthoringWorkspace(manifest, schema) {
  const properties = record(schema?.properties) ?? {};
  const roles = new Map(Object.keys(properties).map(key => [key, []]));
  const owners = new Map();
  const add = (expression, role, scope) => {
    const key = fieldRoot(expression);
    if (!key || !roles.has(key)) return;
    const values = roles.get(key);
    if (!values.includes(role)) values.push(role);
    // 공개 출력으로 쓰는 비공개 필드가 구버전에 있더라도 공개 입력 영역으로 옮기지 않는다.
    if (scope === 'content' && properties[key]?.['x-clack-visibility'] !== 'public') return;
    if (scope && (scope === 'category' || !owners.has(key))) owners.set(key, scope);
  };
  for (const key of ['title', 'description', 'thumbnail', 'thumbnail_fallback']) add(manifest?.output?.metadata?.[key], `metadata.${key}`, 'content');
  const intro = record(manifest?.output?.intro) ?? {};
  for (const key of ['creator_comment', 'description']) add(intro[key], `intro.${key}`, 'content');
  for (const [key, expression] of Object.entries(record(intro.sections) ?? {})) add(expression, `intro.sections.${key}`, 'content');
  for (const expression of Array.isArray(intro.images) ? intro.images : []) add(expression, 'intro.images', 'content');
  // 상세 설명 자동 구성의 재료는 원래 입력에 남긴다. 자동 구성의 결과와 같은 입력이 아니다.
  for (const expression of Array.isArray(intro.description_fallback) ? intro.description_fallback : []) add(expression, 'intro.description_fallback', null);
  if (commonSupported(manifest)) {
    const common = manifest.authoring.common;
    for (const [group, prefix] of [['fields', 'character'], ['listing', 'listing'], ['images', 'images']]) {
      for (const [key, expression] of Object.entries(record(common[group]) ?? {})) {
        add(expression, `${prefix}.${key}`, 'category');
        // 기존 캐릭터 규격도 새 카테고리 역할 선언과 같은 의미 키로 연결한다.
        add(expression, `category.${roleCategory(manifest)}.${key}`, 'category');
      }
    }
    add(common.opening, 'opening', null);
  }
  const sections = [];
  const fields = [];
  const assigned = new Map();
  const declared = manifest?.authoring?.workspace?.version === 1 && Array.isArray(manifest.authoring.workspace.sections) ? manifest.authoring.workspace.sections : [];
  for (const section of declared) {
    if (!section || !['category', 'template'].includes(section.scope) || typeof section.id !== 'string') continue;
    const id = `${section.scope}:${section.id}`;
    if (!sections.some(value => value.id === id)) sections.push({ id, scope: section.scope, title: section.title, fields: [] });
    for (const key of Array.isArray(section.fields) ? section.fields : []) {
      const contentAlias = section.scope === 'category' && typeof categoryOf(manifest) === 'string' && owners.get(key) === 'content' && Object.values(record(section.bindings) ?? {}).includes(key);
      if (Object.hasOwn(properties, key) && !assigned.has(key) && (!owners.has(key) || owners.get(key) === section.scope || contentAlias)) {
        assigned.set(key, id);
        if (contentAlias) owners.set(key, 'category');
      }
    }
    if (section.scope === 'category' && typeof categoryOf(manifest) === 'string') for (const [role, key] of Object.entries(record(section.bindings) ?? {})) {
      if (assigned.get(key) === id) add(key, `category.${roleCategory(manifest)}.${role}`, 'category');
    }
  }
  const legacy = new Map((Array.isArray(schema?.['x-clack-sections']) ? schema['x-clack-sections'] : []).map(section => [section.id, section.title]));
  for (const [id, title] of legacy) if (!sections.some(section => section.id === `template:${id}`)) sections.push({ id: `template:${id}`, scope: 'template', title, fields: [] });
  const defaults = { content: '작품 정보', category: '공통 설정', template: '템플릿 설정' };
  for (const [key, node] of Object.entries(properties)) {
    const declaredId = assigned.get(key);
    const declaredSection = sections.find(section => section.id === declaredId);
    const scope = owners.get(key) ?? declaredSection?.scope ?? 'template';
    const legacyId = scope === 'template' && typeof node?.['x-clack-section'] === 'string' ? node['x-clack-section'] : null;
    const id = declaredId ?? (legacyId ? `template:${legacyId}` : scope);
    let section = sections.find(value => value.id === id);
    if (!section) {
      section = { id, scope, title: legacyId ? legacy.get(legacyId) ?? legacyId : defaults[scope], fields: [] };
      sections.push(section);
    }
    section.fields.push(key);
    fields.push({ key, scope, section: id, title: fieldTitle(node, key), roles: roles.get(key), visibility: ['public', 'private'].includes(node?.['x-clack-visibility']) ? node['x-clack-visibility'] : null });
  }
  // 명시한 섹션의 fields 배열은 등록자가 정한 입력 순서다. 공개 범위로 재정렬하지 않는다.
  for (const section of sections) {
    const source = declared.find(item => `${item.scope}:${item.id}` === section.id);
    if (!Array.isArray(source?.fields)) continue;
    const order = new Map(source.fields.map((key, index) => [key, index]));
    section.fields.sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER));
  }
  // 공통 항목이 먼저 나오고 같은 범위에서는 선언한 순서와 스키마 필드 순서를 유지한다.
  const rank = { content: 0, category: 1, template: 2 };
  return { version: 1, category: typeof categoryOf(manifest) === 'string' ? categoryOf(manifest) : null, fields, sections: sections.filter(section => section.fields.length).sort((a, b) => rank[a.scope] - rank[b.scope]) };
}

/** 작업공간 섹션은 유효한 루트 필드만 한 번 분류하며 기존 공통 소유 범위를 바꿀 수 없다. */
export function inspectAuthoringWorkspace(manifest, schema) {
  const workspace = manifest?.authoring?.workspace;
  if (!workspace || !schema) return [];
  const errors = [];
  const fail = (path, code) => errors.push({ path, code });
  const properties = record(schema.properties) ?? {};
  const canonical = resolveAuthoringWorkspace({ ...manifest, authoring: { ...manifest.authoring, workspace: undefined } }, schema);
  const ownership = new Map(canonical.fields.filter(field => field.scope !== 'template').map(field => [field.key, field.scope]));
  const category = categoryOf(manifest);
  if (commonSupported(manifest) && category && category !== 'character_chat') fail('/authoring/common', 'workspace_category_mismatch');
  const ids = new Set();
  const fields = new Set();
  const bindings = new Set();
  for (const [index, section] of (workspace.sections ?? []).entries()) {
    const path = `/authoring/workspace/sections/${index}`;
    if (ids.has(section.id)) fail(`${path}/id`, 'workspace_section_duplicate');
    ids.add(section.id);
    if (section.scope === 'category' && !category) fail(`${path}/scope`, 'workspace_category_missing');
    if (section.bindings && section.scope !== 'category') fail(`${path}/bindings`, 'workspace_binding_scope');
    for (const [role, key] of Object.entries(record(section.bindings) ?? {})) {
      if (bindings.has(role)) fail(`${path}/bindings/${role}`, 'workspace_binding_duplicate');
      bindings.add(role);
      if (!(section.fields ?? []).includes(key) || !Object.hasOwn(properties, key)) fail(`${path}/bindings/${role}`, 'workspace_binding_field');
    }
    for (const [at, key] of (section.fields ?? []).entries()) {
      const item = `${path}/fields/${at}`;
      if (!Object.hasOwn(properties, key)) fail(item, 'workspace_field_missing');
      if (fields.has(key)) fail(item, 'workspace_field_duplicate');
      fields.add(key);
      const contentAlias = section.scope === 'category' && ownership.get(key) === 'content' && Object.values(record(section.bindings) ?? {}).includes(key);
      if (ownership.has(key) && ownership.get(key) !== section.scope && !contentAlias) fail(item, 'workspace_scope_conflict');
    }
  }
  return errors;
}
