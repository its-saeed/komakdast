export type InterviewShortcutAction =
  | 'extractAndAnswer'
  | 'summarizeSoFar'
  | 'captureWindowUnderCursor'
  | 'showLatestOverlay'
  | 'moveOverlayLeft'
  | 'moveOverlayDown'
  | 'moveOverlayUp'
  | 'moveOverlayRight'
  | 'hideOverlay'
  | 'scrollOverlayUp'
  | 'scrollOverlayDown'
  | 'askAgain'
  | 'toggleOverlayClickThrough';

export interface InterviewShortcutDefinition {
  action: InterviewShortcutAction;
  label: string;
  description: string;
  category: 'Interview actions' | 'Answer overlay';
  defaultShortcut: string;
}

export interface InterviewShortcutSettings {
  enabled: boolean;
  bindings: Record<InterviewShortcutAction, string>;
}

export const INTERVIEW_SHORTCUTS_STORAGE_KEY = 'komakdast:interview-shortcuts';
export const INTERVIEW_SHORTCUTS_CHANGED_EVENT = 'komakdast:interview-shortcuts-changed';

export const INTERVIEW_SHORTCUT_DEFINITIONS: InterviewShortcutDefinition[] = [
  {
    action: 'extractAndAnswer',
    label: 'Extract & Answer',
    description: 'Find the newest complete question and answer it.',
    category: 'Interview actions',
    defaultShortcut: 'Control+Shift+A',
  },
  {
    action: 'summarizeSoFar',
    label: 'Summarize so far',
    description: 'Create a checkpoint summary and extract newly asked questions.',
    category: 'Interview actions',
    defaultShortcut: 'Control+Shift+M',
  },
  {
    action: 'askAgain',
    label: 'Ask current question again',
    description: 'Generate a fresh answer for the newest detected question.',
    category: 'Interview actions',
    defaultShortcut: 'Control+Shift+R',
  },
  {
    action: 'captureWindowUnderCursor',
    label: 'Capture window & answer',
    description: 'Capture the topmost window under the pointer and answer its visible question.',
    category: 'Interview actions',
    defaultShortcut: 'Control+Shift+S',
  },
  {
    action: 'showLatestOverlay',
    label: 'Show interview overlay',
    description: 'Open the persistent interview copilot without bringing Komakdast forward.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+O',
  },
  {
    action: 'moveOverlayLeft',
    label: 'Move overlay left',
    description: 'Nudge the overlay left without changing its size.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+H',
  },
  {
    action: 'moveOverlayDown',
    label: 'Move overlay down',
    description: 'Nudge the overlay down without changing its size.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+J',
  },
  {
    action: 'moveOverlayUp',
    label: 'Move overlay up',
    description: 'Nudge the overlay up without changing its size.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+K',
  },
  {
    action: 'moveOverlayRight',
    label: 'Move overlay right',
    description: 'Nudge the overlay right without changing its size.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+L',
  },
  {
    action: 'hideOverlay',
    label: 'Hide overlay',
    description: 'Hide the overlay while keeping its current response ready.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+X',
  },
  {
    action: 'scrollOverlayUp',
    label: 'Scroll overlay up',
    description: 'Move up through the visible answer.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+ArrowUp',
  },
  {
    action: 'scrollOverlayDown',
    label: 'Scroll overlay down',
    description: 'Move down through the visible answer.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+ArrowDown',
  },
  {
    action: 'toggleOverlayClickThrough',
    label: 'Toggle click-through',
    description: 'Let pointer input pass through the overlay to the app below.',
    category: 'Answer overlay',
    defaultShortcut: 'Control+Shift+T',
  },
];

const LEGACY_OVERLAY_SHORTCUTS: Partial<Record<InterviewShortcutAction, string>> = {
  moveOverlayLeft: 'Control+Alt+H',
  moveOverlayDown: 'Control+Alt+J',
  moveOverlayUp: 'Control+Alt+K',
  moveOverlayRight: 'Control+Alt+L',
  scrollOverlayUp: 'Control+Shift+K',
  scrollOverlayDown: 'Control+Shift+J',
};

export function getDefaultInterviewShortcutSettings(): InterviewShortcutSettings {
  return {
    enabled: true,
    bindings: Object.fromEntries(
      INTERVIEW_SHORTCUT_DEFINITIONS.map(definition => [
        definition.action,
        definition.defaultShortcut,
      ])
    ) as Record<InterviewShortcutAction, string>,
  };
}

export function loadInterviewShortcutSettings(): InterviewShortcutSettings {
  const defaults = getDefaultInterviewShortcutSettings();
  if (typeof window === 'undefined') return defaults;

  try {
    const stored = window.localStorage.getItem(INTERVIEW_SHORTCUTS_STORAGE_KEY);
    if (!stored) return defaults;
    const parsed = JSON.parse(stored) as Partial<InterviewShortcutSettings>;
    const storedBindings: Partial<Record<InterviewShortcutAction, string>> = parsed.bindings ?? {};
    return {
      enabled: parsed.enabled ?? defaults.enabled,
      bindings: Object.fromEntries(
        INTERVIEW_SHORTCUT_DEFINITIONS.map(definition => [
          definition.action,
          storedBindings[definition.action] === LEGACY_OVERLAY_SHORTCUTS[definition.action]
            ? defaults.bindings[definition.action]
            : storedBindings[definition.action] ?? defaults.bindings[definition.action],
        ])
      ) as Record<InterviewShortcutAction, string>,
    };
  } catch {
    return defaults;
  }
}

export function saveInterviewShortcutSettings(settings: InterviewShortcutSettings): void {
  window.localStorage.setItem(INTERVIEW_SHORTCUTS_STORAGE_KEY, JSON.stringify(settings));
  window.dispatchEvent(new CustomEvent(INTERVIEW_SHORTCUTS_CHANGED_EVENT, { detail: settings }));
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
  const modifiers: string[] = [];
  if (event.metaKey) modifiers.push('Command');
  if (event.ctrlKey) modifiers.push('Control');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');

  let key: string | null = null;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (/^F(?:[1-9]|1[0-2])$/.test(event.code)) key = event.code;
  else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) key = event.code;

  if (!key || modifiers.length < 2) return null;
  return [...modifiers, key].join('+');
}

const DISPLAY_TOKENS: Record<string, string> = {
  Command: '⌘',
  CommandOrControl: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

export function formatShortcut(shortcut: string): string {
  return shortcut
    .split('+')
    .map(token => DISPLAY_TOKENS[token] ?? token)
    .join(' ');
}
