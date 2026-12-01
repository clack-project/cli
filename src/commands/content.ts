import { SUPPORTED_LANGS } from '../vendor/clack-types/i18n/langs.js';
import { downloadCreatorExport } from '../lib/content-export.js';
import { registerPublicContentCommands } from './public-content.js';
import { prepareContentThumbnail, uploadContentThumbnail, thumbnailLinkFailure } from '../lib/content-thumbnail.js';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { Option, type Command } from 'commander';
import { z } from 'zod';
import type { Runtime } from '../core/types.js';
import { CliError } from '../core/errors.js';
import { rememberSecret } from '../core/secrets.js';
import { csv, dryRun, mutate, parse } from '../lib/domain.js';
import { inspectContentPackage } from '../lib/content-package.js';

const MAX_BYTES = 30 * 1024 * 1024;
const uuid = (value: unknown): string => parse(z.uuid(), value);


/**
 * 서버 `creatorContentUpdateSchema`(PATCH /v4/creator/contents/:id)와 필드·길이를 맞춘 사본이다.
 * 서버가 최종 판정하고 CLI는 명백히 거부될 값만 요청 전에 막는다. 언어는 서버 SUPPORTED_LANGS(ko·en·ja)와 같다.
 */
const METADATA_LANGS = SUPPORTED_LANGS;
const TAG_PATTERN = /^[\p{L}\p{M}\p{N}_]{1,30}$/u;
const localizedEntry = z.object({
  title: z.string().trim().max(120),
  description: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().max(64)).max(50).optional(),
  thumbnail_id: z.uuid().nullable().optional(),
  source_work: z.string().max(200).nullable().optional(),
  source_credit: z.string().max(2000).nullable().optional(),
}).strict();
export const updateSchema = z.object({
  title: z.string().trim().max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  kind: z.enum(['html', 'gallery', 'slideshow', 'video']).optional(),
  thumbnail_id: z.uuid().nullable().optional(),
  header_visibility: z.enum(['always', 'gesture']).nullable().optional(),
  expected_revision: z.number().int().min(0).optional(),
  target_langs: z.array(z.enum(METADATA_LANGS)).max(METADATA_LANGS.length).optional(),
  metadata_mode: z.enum(['single', 'localized']).optional(),
  metadata_lang: z.enum(METADATA_LANGS).nullable().optional(),
  localized_metadata: z.partialRecord(z.enum(METADATA_LANGS), localizedEntry).nullable().optional(),
  tags: z.array(z.string().max(64)).max(50).optional(),
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (!Object.values(value).some((entry) => entry !== undefined)) issue('변경할 필드를 하나 이상 지정하세요.');
  if (value.tags) {
    const seen = new Set<string>();
    for (const raw of value.tags) {
      const tag = raw.trim().replace(/^#+/, '').trim().normalize('NFC');
      if (!TAG_PATTERN.test(tag)) issue('해시태그는 글자·숫자·밑줄(_)만 사용해 1~30자로 입력하세요.');
      const key = tag.normalize('NFKC').toLowerCase();
      if (key.length > 40) issue('해시태그가 너무 깁니다. 더 짧게 입력하세요.');
      seen.add(key);
    }
    if (seen.size > 10) issue('해시태그는 최대 10개까지 등록할 수 있습니다.');
  }
  if (value.metadata_mode === 'localized') {
    if (!value.metadata_lang) issue('언어별로 입력하려면 --metadata-lang으로 대표 언어를 지정하세요.');
    if (!value.localized_metadata) issue('언어별로 입력하려면 --localized-metadata로 대표 언어 외 언어를 1개 이상 지정하세요.');
  }
  if (value.localized_metadata) {
    for (const [lang, entry] of Object.entries(value.localized_metadata)) {
      if (entry && !entry.title.trim()) issue('선택한 모든 언어의 제목을 입력하세요.');
      if (lang === value.metadata_lang) issue('대표 언어는 --title·--description에 넣고, 언어별 값에는 다른 언어만 넣을 수 있습니다.');
    }
    if (value.metadata_mode === 'single' && Object.keys(value.localized_metadata).length) issue('한 언어(single)로 입력할 때는 언어별 값을 보낼 수 없습니다.');
  }
});

const createSchema = updateSchema.safeExtend({
  title: z.string().trim().min(1).max(120), description: z.string().trim().max(2000).default(''),
  kind: z.enum(['html', 'gallery', 'slideshow', 'video']).default('html'), policy_version: z.literal('2026-09-22'),
});

/** JSON 옵션 값을 읽는다. `none`은 null(해제)이다. */
function jsonOption(name: string, value: string): unknown {
  if (value === 'none') return null;
  try { return JSON.parse(value); } catch { throw new CliError(`${name} 값은 JSON 객체이거나 none이어야 합니다.`); }
}

export async function prepareContentFile(source: string) {
  const file = resolve(source);
  const extension = extname(file).toLowerCase();
  if (!['.html', '.htm', '.zip'].includes(extension)) throw new CliError('HTML 또는 ZIP 파일을 지정하세요.');
  let bytes: Buffer;
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size === 0 || info.size > MAX_BYTES) throw new Error();
    bytes = await readFile(file);
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error();
  } catch { throw new CliError('30 MiB 이하의 비어 있지 않은 파일을 읽을 수 있어야 합니다.'); }
  return { bytes, warnings: extension === '.zip' ? inspectContentPackage(bytes) : [],
    metadata: { filename: basename(file), content_type: extension === '.zip' ? 'application/zip' : 'text/html',
      byte_size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
}

interface UploadSession { upload_id: string; upload_url: string; headers: Record<string, string>; }

/** API 토큰을 전송하지 않고 전용 비공개 S3에만 선택한 파일을 전송한다. */
export async function putContentFile(session: UploadSession, bytes: Buffer, fetcher: typeof fetch = fetch): Promise<void> {
  uuid(session.upload_id);
  let url: URL;
  try {
    url = new URL(session.upload_url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !/^clack-creator-content-(dev|prod)-\d{12}-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)
      || !url.pathname.startsWith('/_staging/')) throw new Error();
  } catch { throw new CliError('콘텐츠 전용 업로드 주소를 확인할 수 없습니다.', 'INVALID_UPLOAD_RESPONSE', 502); }
  const contentType = session.headers?.['Content-Type'];
  const checksum = session.headers?.['x-amz-checksum-sha256'];
  if (!['text/html', 'application/zip'].includes(contentType ?? '')
    || checksum !== createHash('sha256').update(bytes).digest('base64')) {
    throw new CliError('업로드 체크섬과 파일 형식이 일치하지 않습니다.', 'INVALID_UPLOAD_RESPONSE', 502);
  }
  rememberSecret(session.upload_url);
  try {
    const result = await fetcher(url, { method: 'PUT', headers: { 'Content-Type': contentType, 'x-amz-checksum-sha256': checksum },
      body: new Uint8Array(bytes), redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!result.ok) throw new Error();
  } catch { throw new CliError('파일 업로드에 실패했습니다. 새 업로드를 시작하세요.', 'CONTENT_UPLOAD_FAILED', 0); }
}

/** 입력·콘텐츠 ID를 먼저 검사한 후 썸네일을 올린다. dry-run은 GET 설정 조회만 허용하고 업로드·연결은 하지 않는다. */
async function saveWithThumbnail(ctx: import('../core/types.js').CommandContext, method: string, path: string, body: Record<string, unknown>, file?: string, contentId?: string) {
  if (!file) { await mutate(ctx, method, path, body); return; }
  const image = await prepareContentThumbnail(ctx, file);
  if (ctx.options.dryRun) { ctx.output({ dry_run: true, method, path, body: { ...body, thumbnail_id: '<업로드 후 발급>' }, thumbnail: { file: image.path, byte_size: image.bytes.length } }); return; }
  const uploaded = await uploadContentThumbnail(ctx, image);
  try { ctx.output(await ctx.api.request(method, path, { body: { ...body, thumbnail_id: uploaded.data.id } })); }
  catch (failure) { throw thumbnailLinkFailure(ctx, failure, uploaded.data.id, contentId, method === 'POST' ? body : undefined); }
}

/** 서버 키 발급·회전은 PAT보다 오래 사는 비밀값을 새로 만들므로 크리에이터 센터 세션 전용이다. CLI는 요청 없이 안내만 한다. */
const SERVER_KEY_CENTER_ONLY = '서버 키 발급·회전은 크리에이터 센터(내 콘텐츠 → 서버 키)에서만 할 수 있습니다. CLI·MCP의 개인 액세스 토큰으로는 서버 키 조회·폐기만 할 수 있습니다.';
const collection = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '이름은 영숫자·밑줄·붙임표 64자 이하여야 합니다.');
const documentKey = collection;
const keyId = (value: unknown) => { const id = String(value); if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new CliError('서버 키 ID는 양의 정수여야 합니다.'); return id; };

export function registerContentCommands(program: Command, runtime: Runtime): void {
  // 괄호 안 권한 표기는 서버의 PAT 권한 규칙과 같아야 한다. 서버는 submit에만 write·publish 두 권한을 모두 요구한다.
  const content = program.command('content').description('HTML 콘텐츠 등록·앱 확인·심사 관리 (creator-content:read·write·publish)');
  registerPublicContentCommands(content, runtime);
  runtime.action(content.command('config').description('콘텐츠 기능 제공 여부·설정 조회 (로그인 불필요)'), async (ctx) => ctx.output(await ctx.api.request('GET', '/v4/creator/config', { auth: false })));
  runtime.action(content.command('list').description('내 콘텐츠 목록 (creator-content:read)'), async (ctx) => ctx.output(await ctx.api.request('GET', '/v4/creator/contents')));
  runtime.action(content.command('status <id>').description('콘텐츠와 버전별 업로드·심사·공개 상태 (creator-content:read)'), async (ctx, [id]) => ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}`)));
  runtime.action(content.command('create').description('콘텐츠 초안 등록 (creator-content:write)').requiredOption('--title <text>', '제목').option('--description <text>', '설명', '')
    .option('--kind <kind>', 'html|gallery|slideshow|video', 'html').requiredOption('--policy-version <version>', '동의한 콘텐츠 제공 정책 버전')
    .addOption(new Option('--header-visibility <mode>', '헤더: always(상시), gesture(세 손가락 탭), auto(기본 세 손가락 탭)').choices(['always', 'gesture', 'auto']))
    .addOption(new Option('--thumbnail-file <file>', '로컬 썸네일 이미지 업로드 후 연결').conflicts('thumbnailId'))
    .addOption(new Option('--thumbnail-id <uuid|none>', '발급받은 썸네일 ID 또는 기본 이미지').conflicts('thumbnailFile'))
    .option('--target-langs <languages>', '본문 지원 언어: ko,en,ja')
    .option('--metadata-mode <mode>', 'single 또는 localized')
    .option('--metadata-lang <language>', '대표 언어: ko, en 또는 ja')
    .option('--localized-metadata <json>', '언어별 제목·설명·태그·썸네일·원작 표기 JSON'), async (ctx, _args, opts) => {
    const body = parse(createSchema, { title: opts.title, description: opts.description, kind: opts.kind, policy_version: opts.policyVersion, target_langs: opts.targetLangs === undefined ? undefined : csv(opts.targetLangs), metadata_mode: opts.metadataMode, metadata_lang: opts.metadataLang, localized_metadata: opts.localizedMetadata === undefined ? undefined : jsonOption('--localized-metadata', opts.localizedMetadata), header_visibility: opts.headerVisibility === undefined ? undefined : opts.headerVisibility === 'auto' ? null : opts.headerVisibility, thumbnail_id: opts.thumbnailId === undefined ? undefined : opts.thumbnailId === 'none' ? null : opts.thumbnailId });
    await saveWithThumbnail(ctx, 'POST', '/v4/creator/contents', body, opts.thumbnailFile);
  });
  runtime.action(content.command('update <id>').description('콘텐츠 정보(제목·설명·종류·썸네일·메타데이터·태그) 수정 (creator-content:write)')
    .option('--title <text>', '제목 (120자 이하, 빈 값이면 제목 없음)').option('--description <text>', '설명 (2000자 이하)')
    .addOption(new Option('--kind <kind>', '콘텐츠 종류').choices(['html', 'gallery', 'slideshow', 'video']))
    .addOption(new Option('--thumbnail-id <uuid|none>', '썸네일 작업 ID, none이면 기본 이미지로 되돌림').conflicts('thumbnailFile'))
    .addOption(new Option('--header-visibility <mode>', '헤더: always(상시), gesture(세 손가락 탭), auto(기본 세 손가락 탭)').choices(['always', 'gesture', 'auto']))
    .addOption(new Option('--thumbnail-file <file>', '로컬 썸네일 이미지 업로드 후 연결').conflicts('thumbnailId'))
    .addOption(new Option('--metadata-mode <mode>', '메타데이터 입력 방식').choices(['single', 'localized']))
    .option('--metadata-lang <ko|en|ja|none>', '대표 언어')
    .option('--expected-revision <number>', '조회한 콘텐츠 revision과 다르면 변경 거절')
    .option('--target-langs <languages>', '본문 지원 언어: ko,en,ja (다른 언어 접근은 차단하지 않음)')
    .option('--localized-metadata <json|none>', '대표 언어 외 언어별 제목·설명 JSON, 예: \'{"en":{"title":"Title","description":"About"}}\'')
    .option('--tags <list>', '해시태그를 쉼표로 구분해 통째 교체, 빈 문자열이면 모두 삭제'), async (ctx, [id], opts) => {
    const body = parse(updateSchema, {
      title: opts.title, description: opts.description, kind: opts.kind,
      thumbnail_id: opts.thumbnailFile ? null : opts.thumbnailId === undefined ? undefined : opts.thumbnailId === 'none' ? null : opts.thumbnailId,
      header_visibility: opts.headerVisibility === undefined ? undefined : opts.headerVisibility === 'auto' ? null : opts.headerVisibility,
      metadata_mode: opts.metadataMode,
      metadata_lang: opts.metadataLang === undefined ? undefined : opts.metadataLang === 'none' ? null : opts.metadataLang,
      expected_revision: opts.expectedRevision === undefined ? undefined : Number(opts.expectedRevision),
      target_langs: opts.targetLangs === undefined ? undefined : csv(opts.targetLangs),
      localized_metadata: opts.localizedMetadata === undefined ? undefined : jsonOption('--localized-metadata', opts.localizedMetadata),
      tags: opts.tags === undefined ? undefined : csv(opts.tags),
    });
    await saveWithThumbnail(ctx, 'PATCH', `/v4/creator/contents/${uuid(id)}`, body, opts.thumbnailFile, uuid(id));
  });
  runtime.action(content.command('thumbnail <file>').description('로컬 썸네일 업로드와 선택적 콘텐츠 연결 (creator-content:write)')
    .option('--content <uuid>', '업로드 후 이 콘텐츠에 연결').addOption(new Option('--lang <language>', '추가 언어의 썸네일로 연결').choices(METADATA_LANGS)), async (ctx, [file], opts) => {
    const contentId = opts.content === undefined ? undefined : uuid(opts.content);
    if (opts.lang && !contentId) throw new CliError('--lang은 --content와 함께 사용하세요.');
    const image = await prepareContentThumbnail(ctx, file);
    if (ctx.options.dryRun) { ctx.output({ dry_run: true, path: '/v4/creator/thumbnails', file: image.path, byte_size: image.bytes.length, ...(contentId ? { content_id: contentId } : {}) }); return; }
    const uploaded = await uploadContentThumbnail(ctx, image);
    if (!contentId) { ctx.output(uploaded); return; }
    try {
      let body: Record<string, unknown> = { thumbnail_id: uploaded.data.id };
      if (opts.lang) {
        const current = await ctx.api.request<{ metadata_lang?: string; revision: number; localized_metadata?: Record<string, Record<string, unknown>> }>('GET', `/v4/creator/contents/${contentId}`);
        if (current.data.metadata_lang !== opts.lang) {
          const localized = Object.fromEntries(Object.entries(current.data.localized_metadata ?? {}).map(([lang, value]) => {
            const { thumbnail_url: _url, ...entry } = value; return [lang, entry];
          }));
          if (!localized[opts.lang]) throw new CliError('이 언어의 제목·설명을 먼저 등록하세요. 업로드 ID는 상태 조회로 복구할 수 있습니다.');
          localized[opts.lang] = { ...localized[opts.lang], thumbnail_id: uploaded.data.id };
          body = { localized_metadata: localized, expected_revision: current.data.revision };
        }
      }
      const result = await ctx.api.request('PATCH', `/v4/creator/contents/${contentId}`, { body });
      ctx.output({ ...result, thumbnail: uploaded.data });
    } catch (failure) { throw thumbnailLinkFailure(ctx, failure, uploaded.data.id, contentId); }
  });
  runtime.action(content.command('upload <id> <file>').description('HTML/ZIP 업로드로 새 비공개 버전 생성 (creator-content:write)')
    .addOption(new Option('--header <mode>', '헤더 표시').choices(['fixed', 'scroll_hide', 'translucent_scroll_hide', 'floating_close', 'floating_close_safe_area']))
    .addOption(new Option('--color <scheme>', '헤더 색상').choices(['light', 'dark'])), async (ctx, [id, file], opts) => {
    const path = `/v4/creator/contents/${uuid(id)}`;
    const prepared = await prepareContentFile(file!);
    for (const warning of prepared.warnings) process.stderr.write(`패키지 경고: ${warning}\n`);
    const metadata = { ...prepared.metadata, ...(opts.header || opts.color ? { presentation: { schema_version: 1, header_mode: opts.header ?? 'fixed', color_scheme: opts.color ?? 'light' } } : {}) };
    if (dryRun(ctx, 'POST', `${path}/uploads`, metadata)) return;
    const session = (await ctx.api.request<UploadSession>('POST', `${path}/uploads`, { body: metadata })).data;
    await putContentFile(session, prepared.bytes);
    try { ctx.output(await ctx.api.request('POST', `${path}/uploads/${uuid(session.upload_id)}/complete`)); }
    catch (error) {
      if (error instanceof CliError) throw new CliError(`${error.message} 완료만 재시도하려면: clack content complete ${id} ${session.upload_id}`, error.code, error.status);
      throw error;
    }
  });
  runtime.action(content.command('complete <id> <upload-id>').description('업로드 완료 처리 재시도 (creator-content:write)'), async (ctx, [id, uploadId]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/uploads/${uuid(uploadId)}/complete`));
  runtime.action(content.command('preview <id> <version-id>').description('앱 확인용 미리보기 링크 조회 (creator-content:read)'), async (ctx, [id, versionId]) =>
    ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/preview`)));
  runtime.action(content.command('submit <id> <version-id>')
    .description('앱에서 확인 완료한 버전의 심사 제출, 통과 시 공개 (creator-content:write와 creator-content:publish 둘 다 필요)'), async (ctx, [id, versionId]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/submit`, { publish_on_approval: true }, '이 버전을 심사하고 통과하면 공개할까요?'));
  runtime.action(content.command('withdraw <id> <version-id>').description('진행 중인 심사 취소 (creator-content:write)'), async (ctx, [id, versionId]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/review/cancel`, undefined, '이 버전의 심사를 취소할까요?'));
  // 정보(제목·설명·썸네일·메타데이터·인트로)만 바꾼 새 버전을 만든다. 승인·반려된 버전이 원본이고 번들은 재사용한다.
  // 서버가 201(새로 생성)·200(같은 정보의 미게시 버전: 초안·심사 중·승인 미게시)으로 구분해 응답의 created로 알려 준다. 앱 확인·심사는 새 버전에서 다시 받는다.
  runtime.action(content.command('export <id> <version-id>').description('본인 선택 버전의 코드·자산·프로필 ZIP 내려받기 (creator-content:read)')
    .requiredOption('--out <file>', '저장할 새 ZIP 파일 경로'), async (ctx, [id, versionId], opts) => {
      const path = `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/export`;
      if (ctx.options.dryRun) { ctx.output({ dry_run: true, method: 'POST', path, output: resolve(opts.out) }); return; }
      const result = await ctx.api.request<{ download_url: string; byte_size: number; sha256: string }>('POST', path, { body: {} });
      rememberSecret(result.data.download_url);
      ctx.output(await downloadCreatorExport(result.data, opts.out));
    });
  runtime.action(content.command('language-stats <id>').description('요청·표시·본문 언어별 이용 집계 (creator-content:read)'), async (ctx, [id]) => ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}/language-stats`)));
  runtime.action(content.command('intro <id>').description('소개·코멘트 전체 교체 (creator-content:write)').requiredOption('--json <file>', '소개 JSON 파일'), async (ctx, [id], opts) => {
    const body = JSON.parse(await readFile(resolve(opts.json), 'utf8')) as unknown;
    await mutate(ctx, 'PUT', `/v4/creator/contents/${uuid(id)}/intro`, body);
  });
  runtime.action(content.command('thumbnail-generate').description('제목·설명으로 썸네일 작업 생성 (creator-content:write)')
    .option('--title <text>', '선택 언어 제목').option('--description <text>', '선택 언어 설명').option('--content <id>', '본인 콘텐츠 ID')
    .option('--approved-price <cash>', '동의한 현재 생성 요금'), async (ctx, _args, opts) => {
      await mutate(ctx, 'POST', '/v4/creator/thumbnails/generate', { title: opts.title, description: opts.description,
        ...(opts.content ? { content_id: uuid(opts.content) } : {}), ...(opts.approvedPrice ? { approved_price_cash: Number(opts.approvedPrice) } : {}) });
    });
  runtime.action(content.command('thumbnail-status <id>').description('썸네일 작업 결과 조회 (creator-content:read)'), async (ctx, [id]) => ctx.output(await ctx.api.request('GET', `/v4/creator/thumbnails/${uuid(id)}`)));
  runtime.action(content.command('info-version <id> <version-id>').description('바뀐 콘텐츠 정보만 담은 새 버전 생성 (creator-content:write)'), async (ctx, [id, versionId]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/info-version`, undefined,
      '현재 콘텐츠 정보로 이 버전을 복제한 새 초안을 만들까요? 새 버전은 앱 확인과 심사를 다시 받아야 합니다.'));
  // 승인은 됐지만 아직 공개하지 않은 버전을 나중에 공개한다. creator-content:publish 권한이 필요하다.
  runtime.action(content.command('publish <id> <version-id>').description('승인됐지만 공개하지 않은 버전 공개 (creator-content:publish)'), async (ctx, [id, versionId]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/versions/${uuid(versionId)}/publish`, undefined, '승인된 이 버전을 공개할까요?'));
  runtime.action(content.command('unpublish <id>').description('콘텐츠 게시 중단 (creator-content:publish)'), async (ctx, [id]) =>
    mutate(ctx, 'POST', `/v4/creator/contents/${uuid(id)}/unpublish`, undefined, '콘텐츠 게시를 중단할까요?'));

  // 서버 키(csk_)는 PAT로 조회·폐기만 한다. 발급·회전은 크리에이터 센터 세션 전용이라 CLI는 안내만 하고 요청을 보내지 않는다.
  const serverKeys = content.command('server-keys').description('콘텐츠 서버 키 조회·폐기 (platform:read·platform:write, 발급·회전은 크리에이터 센터)');
  runtime.action(serverKeys.command('list <id>').description('서버 키 목록 (platform:read)'), async (ctx, [id]) =>
    ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}/server-keys`)));
  for (const name of ['issue', 'rotate']) {
    runtime.action(serverKeys.command(name).description('크리에이터 센터 전용 안내').argument('[args...]').allowUnknownOption(), async () => {
      throw new CliError(SERVER_KEY_CENTER_ONLY, 'SERVER_KEY_CENTER_ONLY', 403);
    });
  }
  runtime.action(serverKeys.command('revoke <id> <key-id>').description('서버 키 즉시 폐기 (platform:write)'), async (ctx, [id, keyIdValue]) =>
    mutate(ctx, 'DELETE', `/v4/creator/contents/${uuid(id)}/server-keys/${keyId(keyIdValue)}`, undefined, '이 서버 키를 즉시 폐기할까요?'));

  // 공유(shared) 문서는 이용자가 쓴 콘텐츠 데이터다. 콘텐츠 소유자는 모더레이션 목적으로 숨기거나 삭제할 수 있다.
  const shared = content.command('shared').description('공유 문서 조회·숨김·삭제 (platform:read·platform:write)');
  runtime.action(shared.command('collections <id>').description('공유 문서 컬렉션 이름 (platform:read)'), async (ctx, [id]) =>
    ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}/shared-document-collections`)));
  runtime.action(shared.command('list <id> <collection>').description('공유 문서 목록 (platform:read)').option('--limit <count>', '1~100개, 기본 50'), async (ctx, [id, collectionValue], opts) =>
    ctx.output(await ctx.api.request('GET', `/v4/creator/contents/${uuid(id)}/shared-documents/${parse(collection, collectionValue)}`,
      { query: { limit: opts.limit } })));
  runtime.action(shared.command('get <id> <collection> <key>').description('공유 문서 하나 조회 (platform:read)'), async (ctx, [id, collectionValue, keyValue]) =>
    ctx.output(await ctx.api.request('GET',
      `/v4/creator/contents/${uuid(id)}/shared-documents/${parse(collection, collectionValue)}/${parse(documentKey, keyValue)}`)));
  runtime.action(shared.command('hide <id> <collection> <key>').description('공유 문서 숨김 (platform:write)'), async (ctx, [id, collectionValue, keyValue]) =>
    mutate(ctx, 'POST',
      `/v4/creator/contents/${uuid(id)}/shared-documents/${parse(collection, collectionValue)}/${parse(documentKey, keyValue)}/hide`,
      undefined, '이 공유 문서를 숨길까요? 목록·순위에서 제외되며 문서 자체는 남습니다.'));
  runtime.action(shared.command('delete <id> <collection> <key>').description('공유 문서 영구 삭제 (platform:write)'), async (ctx, [id, collectionValue, keyValue]) =>
    mutate(ctx, 'DELETE',
      `/v4/creator/contents/${uuid(id)}/shared-documents/${parse(collection, collectionValue)}/${parse(documentKey, keyValue)}`,
      undefined, '이 공유 문서를 영구 삭제할까요?'));
}
