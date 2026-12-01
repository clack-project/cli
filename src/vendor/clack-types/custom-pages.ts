/** 모노레포 clack-types/custom-pages.ts에서 복사한 파일이다. 이 파일을 직접 수정하지 말고
 * `scripts/sync-vendor-types.mjs`로 갱신한다. */
/** HTML 파일과 함께 심사·고정되는 네이티브 표시 계약. */
export interface ContentPresentation {
  schema_version: 1;
  header_mode: 'fixed' | 'scroll_hide' | 'translucent_scroll_hide' | 'floating_close' | 'floating_close_safe_area';
  color_scheme: 'light' | 'dark';
}

export type CustomPageTargetType = 'profile' | 'space' | 'space_opening';

/** 관리자 목록과 상세에서 커스텀 페이지를 구분한다. */
export interface AdminCustomPageTarget {
  target_type: CustomPageTargetType;
  space_id?: string | null;
}

/** 세계관 인트로 심사에서 서버가 제공하는 결정 종류. */
export type WorldOpeningAdminReviewAction = 'approve' | 'reject';

export interface CustomPageDescriptor<T extends CustomPageTargetType = CustomPageTargetType> {
  id: string;
  target_type: T;
  user_id: number | null;
  space_id: string | null;
  content_id: string;
  version_id: string;
  revision: number;
  presentation: ContentPresentation;
  presentation_hash: string;
}

export interface CustomPage {
  id: string;
  target_type: CustomPageTargetType;
  user_id: number | null;
  space_id: string | null;
  owner_user_id: number;
  content_id: string;
  enabled: boolean;
  suspended: boolean;
  published_version_id: string | null;
  revision: number;
}

export const CREATOR_CONTENT_REJECTION_APPEAL_STATUSES = ['pending', 'accepted', 'upheld', 'stale'] as const;
export type CreatorContentRejectionAppealStatus = (typeof CREATOR_CONTENT_REJECTION_APPEAL_STATUSES)[number];
export type WorldOpeningRejectionAppealTarget = { version_id: string; decision_key: string };
export type WorldOpeningRejectionAppeal = WorldOpeningRejectionAppealTarget & {
  id: string;
  page_id: string;
  space_id: string | null;
  statement: string;
  status: CreatorContentRejectionAppealStatus;
  decision_reason: string | null;
  created_at: string;
  decided_at: string | null;
};
export type WorldOpeningRejectionAppealLatest = {
  target: WorldOpeningRejectionAppealTarget | null;
  appeal: WorldOpeningRejectionAppeal | null;
};
export type AdminWorldOpeningRejectionAppeal = WorldOpeningRejectionAppeal & {
  content_id: string;
  bundle_hash: string;
  creator_user_id: number;
  admin_user_id: number | null;
};
