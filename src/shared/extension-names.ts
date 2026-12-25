// The names Chrome gives an extension beside its functions: constants (`chrome.tabs.TAB_ID_NONE`) and lists of values
// (`chrome.windows.WindowState.FULLSCREEN`), as Chromium 156 describes them (chrome/common/extensions/api). The parts
// electron-chrome-extensions makes come without them, and what is built from a name that is not there fails somewhere
// else: a published extension put `undefined` into the rule it sets its headers by, and the engine refused the rule.

/** A list of values under the names Chrome gives them: `browser_action` is BROWSER_ACTION, `asyncScanning` ASYNC_SCANNING. */
export const valueNames = (...values: string[]): Record<string, string> =>
  Object.fromEntries(values.map((value) => [value.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]/g, '_').toUpperCase(), value]));

const WindowType = valueNames('normal', 'popup', 'panel', 'app', 'devtools', 'custom-tab');

export const EXTENSION_NAMES: Record<string, Record<string, unknown>> = {
  contextMenus: {
    ACTION_MENU_TOP_LEVEL_LIMIT: 6,
    ContextType: valueNames('all', 'page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'launcher', 'browser_action', 'page_action', 'action', 'tab'),
    ItemType: valueNames('normal', 'checkbox', 'radio', 'separator'),
  },
  cookies: {
    OnChangedCause: valueNames('evicted', 'expired', 'explicit', 'expired_overwrite', 'overwrite'),
    SameSiteStatus: valueNames('no_restriction', 'lax', 'strict', 'unspecified'),
  },
  downloads: {
    DangerType: valueNames(
      ...['file', 'url', 'content', 'uncommon', 'host', 'unwanted', 'safe', 'accepted', 'allowlistedByPolicy', 'asyncScanning', 'asyncLocalPasswordScanning', 'passwordProtected', 'blockedTooLarge'],
      ...['sensitiveContentWarning', 'sensitiveContentBlock', 'deepScannedFailed', 'deepScannedSafe', 'deepScannedOpenedDangerous', 'promptForScanning', 'promptForLocalPasswordScanning'],
      ...['accountCompromise', 'blockedScanFailed', 'forceSaveToGdrive', 'forceSaveToOnedrive'],
    ),
    FilenameConflictAction: valueNames('uniquify', 'overwrite', 'prompt'),
    HttpMethod: valueNames('GET', 'POST'),
    InterruptReason: valueNames(
      ...['FILE_FAILED', 'FILE_ACCESS_DENIED', 'FILE_NO_SPACE', 'FILE_NAME_TOO_LONG', 'FILE_TOO_LARGE', 'FILE_VIRUS_INFECTED', 'FILE_TRANSIENT_ERROR', 'FILE_BLOCKED'],
      ...['FILE_SECURITY_CHECK_FAILED', 'FILE_TOO_SHORT', 'FILE_HASH_MISMATCH', 'FILE_SAME_AS_SOURCE', 'NETWORK_FAILED', 'NETWORK_TIMEOUT', 'NETWORK_DISCONNECTED', 'NETWORK_SERVER_DOWN'],
      ...['NETWORK_INVALID_REQUEST', 'SERVER_FAILED', 'SERVER_NO_RANGE', 'SERVER_BAD_CONTENT', 'SERVER_UNAUTHORIZED', 'SERVER_CERT_PROBLEM', 'SERVER_FORBIDDEN', 'SERVER_UNREACHABLE'],
      ...['SERVER_CONTENT_LENGTH_MISMATCH', 'SERVER_CROSS_ORIGIN_REDIRECT', 'USER_CANCELED', 'USER_SHUTDOWN', 'CRASH'],
    ),
    State: valueNames('in_progress', 'interrupted', 'complete'),
  },
  extension: { ViewType: valueNames('tab', 'popup') },
  notifications: { PermissionLevel: valueNames('granted', 'denied'), TemplateType: valueNames('basic', 'image', 'list', 'progress') },
  privacy: {
    AutofillBlockedType: valueNames('contact_info', 'payments', 'identity_docs', 'travel', 'all'),
    IPHandlingPolicy: valueNames('default', 'default_public_and_private_interfaces', 'default_public_interface_only', 'disable_non_proxied_udp'),
  },
  tabs: { MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2, SPLIT_VIEW_ID_NONE: -1, TAB_ID_NONE: -1, TAB_INDEX_NONE: -1, WindowType },
  webNavigation: {
    TransitionQualifier: valueNames('client_redirect', 'server_redirect', 'forward_back', 'from_address_bar'),
    TransitionType: valueNames('link', 'typed', 'auto_bookmark', 'auto_subframe', 'manual_subframe', 'generated', 'start_page', 'form_submit', 'reload', 'keyword', 'keyword_generated'),
  },
  windows: { CreateType: valueNames('normal', 'popup', 'panel'), WindowState: valueNames('normal', 'minimized', 'maximized', 'fullscreen', 'locked-fullscreen'), WindowType },
};

/**
 * Events of what Mozel has no counterpart for: they never come. An extension says what it listens to as its worker
 * starts, and one that is not there would end the worker at that line.
 */
export const EXTENSION_EVENTS_THAT_NEVER_COME: Record<string, string[]> = {
  action: ['onUserSettingsChanged'],
  notifications: ['onPermissionLevelChanged', 'onShowSettings'],
};
