// 모노레포 clack-api-v4/contracts/platform/authoring-semantics.mjs에서 복사한 파일이다. 이 파일을 직접 수정하지 말고
// scripts/sync-vendor-types.mjs로 갱신한다.
import { inspectAuthoringWorkspace } from './authoring-workspace.mjs';

/**
 * 데이터 문서 스키마(output-data.v1)를 로컬 `$ref`까지 따라가며 노드마다 `visit(node, info)`를 부른다.
 * `info`는 `{ pointer, depth, root, visibility, refs }`이며 순환 참조는 따라가지 않고 `info.cycle`로 알린다.
 * 서버(스킬 업로드)·CLI(validate)·validators.mjs가 같은 순회 규칙을 쓴다.
 */
export function walkDataSchema(schema, visit) {
  const defs = schema?.$defs ?? {};
  const step = (node, info) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (typeof node.$ref === 'string') {
      const key = node.$ref.startsWith('#/$defs/') ? node.$ref.slice('#/$defs/'.length) : null;
      if (key === null || !Object.hasOwn(defs, key) || info.refs.includes(key)) { visit(node, { ...info, cycle: key !== null && info.refs.includes(key), unresolved: key === null || !Object.hasOwn(defs, key) }); return; }
      visit(node, info);
      step(defs[key], { ...info, refs: [...info.refs, key] });
      return;
    }
    visit(node, info);
    for (const branch of Array.isArray(node.oneOf) ? node.oneOf : []) step(branch, { ...info, branch: true });
    for (const [name, child] of Object.entries(node.properties && typeof node.properties === 'object' ? node.properties : {})) {
      step(child, { ...info, pointer: `${info.pointer}/${name}`, depth: info.depth + 1, root: info.depth === 0 ? name : info.root,
        visibility: info.depth === 0 ? child?.['x-clack-visibility'] : info.visibility, branch: false });
    }
    if (node.items && typeof node.items === 'object') step(node.items, { ...info, pointer: `${info.pointer}/*`, depth: info.depth + 1, branch: false });
  };
  step(schema, { pointer: '', depth: 0, root: null, visibility: null, refs: [], branch: false });
}

/** 루트 필드를 `$ref` 한 단계까지 풀어 돌려준다(메타데이터 참조 검사용). */
function dataRootField(schema, name) {
  const field = schema?.properties?.[name];
  if (!field || typeof field !== 'object') return null;
  if (typeof field.$ref === 'string' && field.$ref.startsWith('#/$defs/')) {
    const target = schema.$defs?.[field.$ref.slice('#/$defs/'.length)];
    return target && typeof target === 'object' ? { ...target, 'x-clack-visibility': field['x-clack-visibility'] } : null;
  }
  return field;
}

/**
 * 의미 검사 보충 설명의 종류 → 한국어 문장. 검사 결과 한 건은 `{ path, message, code, args? }`이고 `message`는 이 표가 만든다.
 * `code`(소문자 snake_case)와 `args`(문장에 끼워 넣은 값)는 언어와 무관하다. 서버는 이것을 검사 실패 기록의 위치마다 남기고
 * (`issues[].why`·`issues[].args`), 크리에이터 센터 영어 화면이 같은 종류의 영어 문장을 만든다.
 * 종류를 더하거나 이름을 바꾸면 센터 `src/lib/creator/skill-failure-text.ts`의 영어 문장 표도 같이 고친다(양쪽 테스트가 목록을 대조한다).
 * 이미 저장된 기록이 옛 이름을 갖고 있으므로 이름을 바꾸기보다 새 종류를 더한다.
 */
export const SEMANTICS_NOTES = {
  // 스킬 에디터 선언
  editor_document_permissions: () => '에디터에는 document.read와 document.write 권한이 모두 필요합니다.',
  ai_suggest_needs_ai_fill: () => 'ai.suggest 권한에는 authoring.ai_fill.enabled가 필요합니다.',
  image_permission_needs_tool: () => 'tools.image.generate 권한에는 authoring.tools의 image.generate 선언이 필요합니다.',
  editor_slot_aspect: () => '에디터 스킬은 슬롯 비율(aspect: slot)을 쓸 수 없습니다. 자산 노드의 x-clack-asset.aspect를 쓰세요.',
  asset_limits_missing: () => '자산 노드가 있는 데이터 스키마에는 output.data.assets 한도가 필요합니다.',
  asset_limits_unused: () => '자산 노드가 없는데 자산 한도를 선언했습니다.',
  image_permission_no_asset: () => '이미지를 넣을 자산 노드가 없습니다.',
  ai_suggest_no_node: () => 'x-clack-ai.suggest가 켜진 노드가 없습니다.',
  metadata_text_key: () => '공개 문자열 루트 키를 가리켜야 합니다.',
  metadata_asset_key: () => '공개 자산 루트 키를 가리켜야 합니다(인덱스 표기 불가).',
  // 콘텐츠 인트로
  intro_image_not_slot: () => '인트로 이미지는 output.asset_slots의 필드만 쓸 수 있습니다.',
  intro_images_over: ({ max }) => `인트로 이미지는 슬롯 최대 장수 합계가 ${max}장 이하여야 합니다.`,
  intro_text_field: () => '공개 문자열(text·textarea) 폼 필드를 가리켜야 합니다.',
  intro_text_too_long: ({ max }) => `가리키는 폼 필드의 최대 길이가 ${max}자 이하여야 합니다.`,
  intro_section_field: () => '소개 섹션은 공개 문자열(text·textarea) 폼 필드만 가리킬 수 있습니다.',
  intro_section_too_long: () => '소개 섹션의 최대 길이는 2,000자입니다.',
  intro_sections_total: () => '소개 섹션의 최대 길이 합계는 6,000자입니다.',
  intro_fallback_field: () => '문자열(text·textarea) 폼 필드만 자동 구성에 쓸 수 있습니다.',
  intro_fallback_too_long: ({ max }) => `자동 구성 최대 길이(라벨 포함)가 ${max}자를 넘습니다.`,
  // 도구·이미지 슬롯
  tool_duplicate: () => '도구 이름을 중복 선언할 수 없습니다.',
  tool_batch_over_calls: () => '일괄 생성 수는 세션 호출 수를 넘을 수 없습니다.',
  slot_field_duplicate: () => '슬롯 필드는 중복할 수 없습니다.',
  slot_multiple_range: () => '다중 슬롯 최소 수는 최대 수보다 클 수 없습니다.',
  slot_path_duplicate: () => '슬롯 파일 경로는 중복할 수 없습니다.',
  slot_widget_mismatch: () => '슬롯과 이미지 위젯 종류가 일치해야 합니다.',
  // 폼 필드 참조
  form_field_missing: () => '선언한 폼 필드가 없습니다.',
  slot_index_invalid: () => '다중 이미지 슬롯의 유효한 인덱스가 필요합니다.',
  content_ref_declaration: () => 'content_ref에는 문자열과 x-clack-source 선언이 필요합니다.',
  content_ref_import_chain: () => '다른 content_ref 필드로 가져올 수 없습니다.',
  source_without_content_ref: () => 'x-clack-source는 content_ref에만 선언합니다.',
  image_list_declaration: () => 'image_list에는 객체 배열과 자산 선언이 필요합니다.',
  // 모든 유형의 선언 기반 작업공간
  workspace_binding_scope: () => '공통 역할 연결은 카테고리 범위의 섹션에서만 선언합니다.',
  workspace_binding_duplicate: () => '같은 카테고리 공통 역할을 두 섹션에서 선언할 수 없습니다.',
  workspace_binding_field: () => '공통 역할은 같은 섹션에 포함된 실제 루트 필드만 가리킬 수 있습니다.',
  workspace_section_duplicate: () => '작업공간 섹션 식별자는 중복할 수 없습니다.',
  workspace_field_missing: () => '작업공간이 가리키는 루트 필드가 없습니다.',
  workspace_field_duplicate: () => '한 입력 필드는 하나의 작업공간 섹션에만 놓을 수 있습니다.',
  workspace_scope_conflict: () => '출력·공통 규격이 소유하는 필드를 다른 범위의 섹션으로 옮길 수 없습니다.',
  workspace_category_mismatch: () => '캐릭터 공통 규격은 캐릭터챗 분류에서만 사용할 수 있습니다.',
  workspace_category_missing: () => '카테고리 입력 섹션을 선언하려면 템플릿의 분류가 필요합니다.',
  // 공통 캐릭터 정보 수신 선언(authoring.common, 규격 clack.character.common v1)
  common_template_only: () => '공통 정보 수신 선언(authoring.common)은 modes에 template이 있고 authoring.editor가 없는 폼 스킬만 쓸 수 있습니다.',
  common_field_duplicate: () => '한 폼 필드를 두 곳 이상의 공통 정보 항목에 연결할 수 없습니다.',
  common_visibility_mismatch: () => '연결한 폼 필드의 공개 범위가 규격과 다릅니다(이름·한 줄 소개·목록 정보·이미지·첫 장면은 공개, 나머지 공통 항목은 비공개).',
  common_widget_mismatch: () => '연결한 폼 필드의 종류(type·x-clack-widget)가 규격과 맞지 않습니다.',
  common_limit_over: ({ max }) => `연결한 폼 필드의 최대 길이·개수가 규격 상한(${max})을 넘거나 선언되지 않았습니다.`,
};

/** 스킬 에디터(`authoring.editor`) 선언의 필드 간 관계. `data`는 output.data.schema 파일을 파싱한 객체다(없으면 선언만 본다). */
function inspectEditorSemantics(skill, data, fail) {
  const editor = skill.authoring?.editor;
  if (!editor) return;
  const permissions = new Set(editor.permissions ?? []);
  if (!permissions.has('document.read') || !permissions.has('document.write')) fail('/authoring/editor/permissions', 'editor_document_permissions');
  if (permissions.has('ai.suggest') && skill.authoring?.ai_fill?.enabled !== true) fail('/authoring/editor/permissions', 'ai_suggest_needs_ai_fill');
  const imageTool = (skill.authoring?.tools ?? []).find((tool) => tool.tool === 'image.generate');
  if (permissions.has('tools.image.generate') && !imageTool) fail('/authoring/editor/permissions', 'image_permission_needs_tool');
  if (editor.form_binding?.version === 1) return;
  if (imageTool?.aspect === 'slot') fail('/authoring/tools', 'editor_slot_aspect');
  if (!data) return;
  let assets = 0;
  let suggest = 0;
  walkDataSchema(data, (node) => {
    if (node['x-clack-asset']) assets++;
    if (node['x-clack-ai']?.suggest === true) suggest++;
  });
  if (assets > 0 && !skill.output?.data?.assets) fail('/output/data/assets', 'asset_limits_missing');
  if (assets === 0 && skill.output?.data?.assets) fail('/output/data/assets', 'asset_limits_unused');
  if (assets === 0 && permissions.has('tools.image.generate')) fail('/authoring/editor/permissions', 'image_permission_no_asset');
  if (suggest === 0 && permissions.has('ai.suggest')) fail('/authoring/editor/permissions', 'ai_suggest_no_node');
  const metadata = skill.output?.metadata ?? {};
  for (const key of ['title', 'description']) {
    if (metadata[key] === undefined) continue;
    const field = dataRootField(data, metadata[key]);
    if (!field || field.type !== 'string' || field['x-clack-asset'] || field['x-clack-visibility'] !== 'public') fail(`/output/metadata/${key}`, 'metadata_text_key');
  }
  for (const key of ['thumbnail', 'thumbnail_fallback']) {
    if (metadata[key] === undefined) continue;
    const field = dataRootField(data, metadata[key]);
    if (!field || !field['x-clack-asset'] || field['x-clack-visibility'] !== 'public') fail(`/output/metadata/${key}`, 'metadata_asset_key');
  }
}

/**
 * 공통 캐릭터 정보 규격 `clack.character.common` v1(캐릭터챗 다중 템플릿 계약 `_plans/_done/character-chat-multi-template/p1-contract.md` §2.1·§2.4).
 * 서버의 `composeTemplateValues`(`src/lib/creator-content-common.ts`)와 센터 사본이 같은 표를 쓰고, 공용 픽스처
 * `fixtures/character-common/compose.json`의 `spec`이 두 구현의 표를 대조하는 기준이다.
 * `kind`: text(text·textarea 문자열) / list(문자열 배열 list) / chips(문자열 배열 chips) / rating / image / image_list.
 * `max`는 문자열 최대 길이, 배열 최대 개수이고 `item_max`는 배열 항목 최대 길이다.
 */
export const CHARACTER_COMMON_SPEC = {
  spec: 'clack.character.common',
  supported_versions: [1],
  fields: {
    name: { kind: 'text', visibility: 'public', min: 1, max: 30, required: true },
    tagline: { kind: 'text', visibility: 'public', min: 1, max: 60, required: true },
    appearance: { kind: 'text', visibility: 'private', max: 20000 },
    personality: { kind: 'text', visibility: 'private', max: 20000 },
    speech_style: { kind: 'text', visibility: 'private', max: 20000 },
    background: { kind: 'text', visibility: 'private', max: 20000 },
    relationship: { kind: 'text', visibility: 'private', max: 20000 },
    prohibitions: { kind: 'list', visibility: 'private', max: 20000, item_max: 20000 },
  },
  listing: {
    rating: { kind: 'rating', visibility: 'public', values: ['all', '12', '15'] },
    tags: { kind: 'chips', visibility: 'public', max: 5, item_max: 12 },
    source_work: { kind: 'text', visibility: 'public', max: 60 },
  },
  images: {
    portrait: { kind: 'image', visibility: 'public' },
    cover: { kind: 'image', visibility: 'public' },
    background: { kind: 'image', visibility: 'public' },
    gallery: { kind: 'image_list', visibility: 'public', max: 6 },
  },
};

/** 규격 항목 하나를 대상 폼 필드가 받을 수 있는지 본다. 어긋난 종류 하나를 돌려주고 맞으면 null. */
function commonFieldProblem(rule, node) {
  if (node['x-clack-visibility'] !== rule.visibility) return { code: 'common_visibility_mismatch' };
  const widget = node['x-clack-widget'];
  const stringItems = node.items?.type === 'string';
  if (rule.kind === 'text') {
    if (node.type !== 'string' || !INTRO_TEXT_WIDGETS.has(widget)) return { code: 'common_widget_mismatch' };
    if (!Number.isSafeInteger(node.maxLength) || node.maxLength > rule.max) return { code: 'common_limit_over', args: { max: rule.max } };
  } else if (rule.kind === 'list' || rule.kind === 'chips') {
    if (node.type !== 'array' || widget !== rule.kind || !stringItems) return { code: 'common_widget_mismatch' };
    if (!Number.isSafeInteger(node.maxItems) || node.maxItems > rule.max) return { code: 'common_limit_over', args: { max: rule.max } };
    if (!Number.isSafeInteger(node.items.maxLength) || node.items.maxLength > rule.item_max) return { code: 'common_limit_over', args: { max: rule.item_max } };
  } else if (rule.kind === 'rating') {
    if (node.type !== 'string' || widget !== 'rating') return { code: 'common_widget_mismatch' };
  } else if (rule.kind === 'image') {
    if (node.type !== 'string' || widget !== 'image') return { code: 'common_widget_mismatch' };
  } else if (rule.kind === 'image_list') {
    if (node.type !== 'array' || widget !== 'image_list') return { code: 'common_widget_mismatch' };
    if (!Number.isSafeInteger(node.maxItems) || node.maxItems > rule.max) return { code: 'common_limit_over', args: { max: rule.max } };
  }
  return null;
}

/**
 * 공통 정보 수신 선언(`authoring.common`)의 필드 관계(계약 §2.4 의미 검사 1~4·6). 5번(템플릿 필수 필드 대 빈 공통 값)은 선언이 아니라
 * 입력 값의 문제라 `composeTemplateValues`가 `TEMPLATE_REQUIRES_COMMON_FIELD`로 알린다.
 * - 폼 스킬 전용: `authoring.modes`에 template이 있고 `authoring.editor`가 없어야 한다.
 * - 대상 필드가 폼에 있고 한 필드가 두 항목(`opening` 포함)에 연결되지 않는다.
 * - 공개 범위·종류(위젯)·상한이 규격과 맞는다. 대상이 더 큰 값을 받겠다고 선언하면 거부한다(규격보다 큰 값을 받을 방법이 없다).
 */
function inspectCommonSemantics(skill, form, fail) {
  const common = skill.authoring?.common;
  if (!common) return;
  if (!skill.authoring?.modes?.includes('template') || skill.authoring?.editor) fail('/authoring/common', 'common_template_only');
  if (!form) return;
  const properties = form.properties ?? {};
  const used = new Map();
  const check = (path, name, rule) => {
    if (typeof name !== 'string') return;
    const node = Object.hasOwn(properties, name) ? properties[name] : null;
    if (!node || typeof node !== 'object') { fail(path, 'form_field_missing'); return; }
    if (used.has(name)) fail(path, 'common_field_duplicate');
    used.set(name, path);
    const problem = commonFieldProblem(rule, node);
    if (problem) fail(path, problem.code, problem.args);
  };
  for (const [section, rules] of [['fields', CHARACTER_COMMON_SPEC.fields], ['listing', CHARACTER_COMMON_SPEC.listing], ['images', CHARACTER_COMMON_SPEC.images]]) {
    for (const [key, rule] of Object.entries(rules)) check(`/authoring/common/${section}/${key}`, common[section]?.[key], rule);
  }
  check('/authoring/common/opening', common.opening, { kind: 'text', visibility: 'public', max: Number.MAX_SAFE_INTEGER });
}

/** 콘텐츠 인트로 한도(인트로 계획 _plans/_done/creator-content-intro-plan.md §3.2·§3.9, U2·U3). 서버 `src/lib/creator-content-intro.ts`와 같은 값이다. */
const INTRO_MAX_IMAGES = 8;
const INTRO_CREATOR_COMMENT_MAX = 500;
const INTRO_DESCRIPTION_MAX = 5000;
/** 인트로 문구로 쓸 수 있는 자유 입력 위젯. 이미지(uuid)·가져오기(content_ref)·선택형 문자열은 쓰지 않는다. */
const INTRO_TEXT_WIDGETS = new Set(['text', 'textarea']);

const labelRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);

/**
 * 폼 필드 라벨(인트로 후속 F5 설계 `_plans/_done/creator-content-intro-followups-design.md` §2.2·§2.3):
 * `x-clack-i18n[lang]` → `x-clack-i18n.ko` → `title` → `fallback` 순서로, 문자열이 아니거나 빈 후보는 건너뛴다.
 * `options.normalize`를 주면 후보마다 적용한 뒤 빈 값을 건너뛴다(자동 구성은 NFC·앞뒤 공백 제거, 서버 `src/lib/skill-intro.ts`).
 * 크리에이터 센터 `schemaLabel`·스킬 에디터 `nodeLabel`과 같은 순서다(센터는 다른 패키지라 사본을 쓴다).
 */
export function formFieldLabel(node, fallback, lang = 'ko', options = {}) {
  const field = labelRecord(node);
  const i18n = labelRecord(field?.['x-clack-i18n']);
  const normalize = typeof options.normalize === 'function' ? options.normalize : (value) => value;
  for (const candidate of [i18n?.[lang], i18n?.ko, field?.title]) {
    if (typeof candidate !== 'string') continue;
    const label = normalize(candidate);
    if (label) return label;
  }
  return fallback;
}

const introLabelText = (value) => value.normalize('NFC').trim();

/**
 * 자동 구성 라벨의 최대 길이(F5 설계 §2.8). 라벨 언어는 콘텐츠 대표 언어로 정해지므로 어느 언어로 패키징해도 넘지 않도록
 * `max(len(title||name), len(x-clack-i18n의 각 언어 값))`으로 센다. 값은 서버 `skillIntroFieldLabel`처럼 NFC·앞뒤 공백 제거 뒤 길이다.
 */
function introFieldLabelMaxLength(name, field) {
  const title = typeof field?.title === 'string' ? introLabelText(field.title) : '';
  const lengths = [(title || name).length];
  for (const value of Object.values(labelRecord(field?.['x-clack-i18n']) ?? {})) {
    if (typeof value === 'string') lengths.push(introLabelText(value).length);
  }
  return Math.max(...lengths);
}

/**
 * 콘텐츠 인트로 출력 선언(`output.intro`, 인트로 계획 §3.9)의 필드 관계.
 * - images: `output.asset_slots`의 field만. 단일 슬롯은 1장, multiple은 max장으로 세어 합계 8 이하(폼 없이도 검사한다).
 * - creator_comment·description: 공개(`x-clack-visibility: public`) 자유 입력 문자열 필드, 최대 길이 500·5000 이하.
 * - description_fallback: 자유 입력 문자열 필드만(공개 범위 무관 — 비공개 설정을 공개하는 유일한 명시 예외).
 *   자동 구성 최대 길이(필드마다 라벨+줄바꿈+최대 길이, 항목 사이 빈 줄)가 5000자를 넘으면 거부한다. 라벨은 언어별 가장 긴 값으로 센다.
 */
function inspectIntroSemantics(skill, form, slots, fail) {
  const intro = skill.output?.intro;
  if (!intro) return;
  let images = 0;
  for (const name of intro.images ?? []) {
    const slot = slots.find((entry) => entry.field === name);
    if (!slot) { fail('/output/intro/images', 'intro_image_not_slot'); continue; }
    images += slot.multiple ? slot.multiple.max : 1;
  }
  if (images > INTRO_MAX_IMAGES) fail('/output/intro/images', 'intro_images_over', { max: INTRO_MAX_IMAGES });
  if (!form) return;
  const properties = form.properties ?? {};
  const textField = (name) => {
    const field = Object.hasOwn(properties, name) ? properties[name] : null;
    return field && field.type === 'string' && INTRO_TEXT_WIDGETS.has(field['x-clack-widget']) && Number.isSafeInteger(field.maxLength) ? field : null;
  };
  for (const [key, max] of [['creator_comment', INTRO_CREATOR_COMMENT_MAX], ['description', INTRO_DESCRIPTION_MAX]]) {
    if (intro[key] === undefined) continue;
    const field = textField(intro[key]);
    if (!field || field['x-clack-visibility'] !== 'public') fail(`/output/intro/${key}`, 'intro_text_field');
    else if (field.maxLength > max) fail(`/output/intro/${key}`, 'intro_text_too_long', { max });
  }
  let sectionLength = 0;
  for (const [key, name] of Object.entries(intro.sections ?? {})) {
    const field = textField(name);
    if (!field || field['x-clack-visibility'] !== 'public') fail(`/output/intro/sections/${key}`, 'intro_section_field');
    else {
      if (field.maxLength > 2000) fail(`/output/intro/sections/${key}`, 'intro_section_too_long');
      sectionLength += field.maxLength;
    }
  }
  if (sectionLength > 6000) fail('/output/intro/sections', 'intro_sections_total');
  const fallback = intro.description_fallback ?? [];
  let composed = 0;
  for (const name of fallback) {
    const field = textField(name);
    if (!field) { fail('/output/intro/description_fallback', 'intro_fallback_field'); continue; }
    composed += introFieldLabelMaxLength(name, field) + 1 + field.maxLength;
  }
  composed += Math.max(0, fallback.length - 1) * 2;
  if (composed > INTRO_DESCRIPTION_MAX) fail('/output/intro/description_fallback', 'intro_fallback_too_long', { max: INTRO_DESCRIPTION_MAX });
}

/**
 * 공개 제작 규격의 필드 간 관계를 서버와 CLI에서 함께 검증한다.
 * 에디터 스킬은 `form` 대신 `data`(output.data.schema를 파싱한 객체)를 세 번째 인자로 넘긴다.
 * 결과 한 건은 `{ path, message, code, args? }`다. `code`는 `SEMANTICS_NOTES`의 종류 이름이다.
 */
export function inspectAuthoringSemantics(skill, form, data) {
  const errors = [];
  const fail = (path, code, args) => errors.push({ path, message: SEMANTICS_NOTES[code](args ?? {}), code, ...(args ? { args } : {}) });
  inspectEditorSemantics(skill, data, fail);
  for (const issue of inspectAuthoringWorkspace(skill, form ?? data)) fail(issue.path, issue.code);
  if (skill.authoring?.multilingual && form) {
    for (const [key, visibility] of [['conversation_locales', 'public'], ['conversation_locale_private', 'private']]) {
      const field = form?.properties?.[key];
      if (!field || field.type !== 'string' || field['x-clack-widget'] !== 'textarea') fail(`/authoring/multilingual/${key}`, 'form_field_missing');
      else if (field['x-clack-visibility'] !== visibility) fail(`/authoring/multilingual/${key}`, 'common_visibility_mismatch');
    }
  }
  const tools = skill.authoring?.tools ?? [];
  if (new Set(tools.map((tool) => tool.tool)).size !== tools.length) fail('/authoring/tools', 'tool_duplicate');
  for (const tool of tools) if (tool.batch_max > tool.max_calls) fail('/authoring/tools', 'tool_batch_over_calls');
  const slots = skill.output?.asset_slots ?? [];
  const paths = new Set();
  const fields = new Set();
  for (const slot of slots) {
    if (fields.has(slot.field)) fail('/output/asset_slots', 'slot_field_duplicate');
    fields.add(slot.field);
    if (slot.multiple && slot.multiple.min > slot.multiple.max) fail('/output/asset_slots', 'slot_multiple_range');
    for (let index = 0; index < (slot.multiple?.max ?? 1); index++) {
      const path = slot.multiple ? slot.multiple.path.replace('{n}', String(index)) : slot.path;
      if (paths.has(path)) fail('/output/asset_slots', 'slot_path_duplicate');
      paths.add(path);
    }
  }
  inspectIntroSemantics(skill, form, slots, fail);
  inspectCommonSemantics(skill, form, fail);
  if (!form) return errors;
  const properties = form.properties ?? {};
  const exists = (expression, path) => {
    const match = /^([a-z][a-z0-9_-]*)(?:\[(\d+)\])?$/.exec(expression);
    if (!match || !Object.hasOwn(properties, match[1])) { fail(path, 'form_field_missing'); return; }
    if (match[2] !== undefined) {
      const slot = slots.find((value) => value.field === match[1]);
      if (!slot?.multiple || Number(match[2]) >= slot.multiple.max) fail(path, 'slot_index_invalid');
    }
  };
  const entity = skill.output?.entity_map;
  if (entity) {
    for (const key of ['name', 'summary', 'portrait']) if (entity[key]) exists(entity[key], `/output/entity_map/${key}`);
    for (const name of entity.exports ?? []) exists(name, '/output/entity_map/exports');
  }
  for (const slot of slots) {
    const node = properties[slot.field];
    if (!node || node['x-clack-widget'] !== (slot.multiple ? 'image_list' : 'image')) fail('/output/asset_slots', 'slot_widget_mismatch');
  }
  for (const [name, node] of Object.entries(properties)) {
    if (node['x-clack-widget'] === 'content_ref') {
      if (node.type !== 'string' || !node['x-clack-source']) fail(`/properties/${name}`, 'content_ref_declaration');
      for (const target of Object.keys(node['x-clack-source']?.import ?? {})) {
        exists(target, `/properties/${name}/x-clack-source/import`);
        if (properties[target]?.['x-clack-widget'] === 'content_ref') fail(`/properties/${name}`, 'content_ref_import_chain');
      }
    } else if (node['x-clack-source']) fail(`/properties/${name}`, 'source_without_content_ref');
    if (node['x-clack-widget'] === 'image_list' && (node.type !== 'array' || node.items?.type !== 'object' || !node['x-clack-asset'])) fail(`/properties/${name}`, 'image_list_declaration');
  }
  return errors;
}

/**
 * 직전 승인 버전 대비 데이터 스키마 공개 범위 변경 검사(계약 §2-5·§4-10). 이전에 비공개(`private`)였던 루트 키가
 * 새 버전에서 공개(`public`)가 되면 오류다. 업로드는 422 `SKILL_DATA_VISIBILITY_CHANGED`, 업그레이드는
 * 스냅샷에 값이 있는 키에 한해 409 `DATA_VISIBILITY_CHANGED`로 쓴다. 공개→비공개 전환과 키 추가·삭제는 여기서 막지 않는다.
 */
export function inspectDataVisibilityChange(previous, next) {
  const errors = [];
  for (const [key, field] of Object.entries(previous?.properties ?? {})) {
    if (field?.['x-clack-visibility'] !== 'private') continue;
    if (next?.properties?.[key]?.['x-clack-visibility'] === 'public') {
      errors.push({ path: `/properties/${key}`, message: `비공개였던 ${key} 키를 공개로 바꿀 수 없습니다(이미 입력한 비공개 값이 공개됩니다).` });
    }
  }
  return errors;
}
