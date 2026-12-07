import type { ShortcutBinding } from '@proj-airi/stage-shared/global-shortcut'

export const pushToTalkShortcut = {
  id: 'push-to-talk',
  accelerator: { modifiers: ['ctrl', 'shift'], key: 'F8' },
  scope: 'global',
} satisfies ShortcutBinding
