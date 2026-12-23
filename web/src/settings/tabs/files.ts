import type * as O from 'obsidian';
import type * as I from '../../obsidian/internal';
import { t } from '../strings';
import { BuiltinSettingTab } from './base';

type AttachmentMode = 'root' | 'current' | 'subfolder' | 'folder';

/** How `attachmentFolderPath` encodes the four choices (vault-format §1.2). */
function attachmentMode(path: string): AttachmentMode {
  if (path === '/' || path === '') return 'root';
  if (path === './' || path === '.') return 'current';
  return path.startsWith('./') ? 'subfolder' : 'folder';
}

/** The "Files and links" tab. Three of its controls are views onto one config key and are mapped by hand. */
export class FileSettingTab extends BuiltinSettingTab {
  constructor(app: I.AppInternal) {
    super(app, 'file', t('tab.file'), 'lucide-folder-closed');
  }

  private config<T>(key: string): T {
    return this.app.vault.getConfig(key) as T;
  }

  getSettingDefinitions(): O.SettingDefinitionItem[] {
    return [
      {
        type: 'group',
        heading: t('file.group.files'),
        items: [
          {
            name: t('file.newFileLocation'),
            desc: t('file.newFileLocation.desc'),
            control: {
              type: 'dropdown',
              key: 'newFileLocation',
              options: { root: t('file.newFileLocation.root'), current: t('file.newFileLocation.current'), folder: t('file.newFileLocation.folder') },
            },
          },
          {
            name: t('file.newFileFolderPath'),
            desc: t('file.newFileFolderPath.desc'),
            visible: () => this.config<string>('newFileLocation') === 'folder',
            control: { type: 'folder', key: 'newFileFolderPath', placeholder: t('file.newFileFolderPath.placeholder') },
          },
          { name: t('file.promptDelete'), desc: t('file.promptDelete.desc'), control: { type: 'toggle', key: 'promptDelete' } },
          {
            name: t('file.trashOption'),
            desc: t('file.trashOption.desc'),
            control: { type: 'dropdown', key: 'trashOption', options: { local: t('file.trashOption.local'), none: t('file.trashOption.none') } },
          },
          {
            name: t('file.showUnsupportedFiles'),
            desc: t('file.showUnsupportedFiles.desc'),
            control: { type: 'toggle', key: 'showUnsupportedFiles' },
          },
        ],
      },
      {
        type: 'group',
        heading: t('file.group.links'),
        items: [
          { name: t('file.alwaysUpdateLinks'), desc: t('file.alwaysUpdateLinks.desc'), control: { type: 'toggle', key: 'alwaysUpdateLinks' } },
          {
            name: t('file.newLinkFormat'),
            desc: t('file.newLinkFormat.desc'),
            control: {
              type: 'dropdown',
              key: 'newLinkFormat',
              options: { shortest: t('file.newLinkFormat.shortest'), relative: t('file.newLinkFormat.relative'), absolute: t('file.newLinkFormat.absolute') },
            },
          },
          { name: t('file.useMarkdownLinks'), desc: t('file.useMarkdownLinks.desc'), control: { type: 'toggle', key: 'useWikilinks' } },
        ],
      },
      {
        type: 'group',
        heading: t('file.group.attachments'),
        items: [
          {
            name: t('file.attachmentFolderPath'),
            desc: t('file.attachmentFolderPath.desc'),
            control: {
              type: 'dropdown',
              key: 'attachmentMode',
              options: {
                root: t('file.attachmentFolderPath.root'),
                current: t('file.attachmentFolderPath.current'),
                subfolder: t('file.attachmentFolderPath.subfolder'),
                folder: t('file.attachmentFolderPath.folder'),
              },
            },
          },
          {
            name: t('file.attachmentFolder'),
            desc: t('file.attachmentFolder.desc'),
            visible: () => attachmentMode(this.config<string>('attachmentFolderPath') ?? '/') === 'folder',
            control: { type: 'folder', key: 'attachmentFolder', placeholder: t('file.attachmentFolder.placeholder') },
          },
          {
            name: t('file.attachmentSubfolder'),
            desc: t('file.attachmentSubfolder.desc'),
            visible: () => attachmentMode(this.config<string>('attachmentFolderPath') ?? '/') === 'subfolder',
            control: { type: 'text', key: 'attachmentSubfolder', placeholder: t('file.attachmentFolder.placeholder') },
          },
          {
            name: t('file.deleteUnlinkedAttachments'),
            desc: t('file.deleteUnlinkedAttachments.desc'),
            control: {
              type: 'dropdown',
              key: 'deleteUnlinkedAttachments',
              options: {
                ask: t('file.deleteUnlinkedAttachments.ask'),
                always: t('file.deleteUnlinkedAttachments.always'),
                never: t('file.deleteUnlinkedAttachments.never'),
              },
            },
          },
        ],
      },
      {
        type: 'group',
        heading: t('file.group.advanced'),
        items: [{ name: t('file.userIgnoreFilters'), desc: t('file.userIgnoreFilters.desc'), control: { type: 'textarea', key: 'userIgnoreFilters', rows: 4 } }],
      },
    ];
  }

  getControlValue(key: string): unknown {
    const attachments = this.config<string>('attachmentFolderPath') ?? '/';
    switch (key) {
      case 'useWikilinks':
        return !this.config<boolean>('useMarkdownLinks');
      case 'trashOption':
        // There is no system trash behind a browser; `system` behaves like the vault trash.
        return this.config<string>('trashOption') === 'none' ? 'none' : 'local';
      case 'attachmentMode':
        return attachmentMode(attachments);
      case 'attachmentFolder':
        return attachmentMode(attachments) === 'folder' ? attachments : '';
      case 'attachmentSubfolder':
        return attachmentMode(attachments) === 'subfolder' ? attachments.slice(2) : '';
      case 'userIgnoreFilters':
        return (this.config<string[] | null>('userIgnoreFilters') ?? []).join('\n');
      case 'newFileFolderPath':
        return this.config<string>('newFileFolderPath') === '/' ? '' : this.config<string>('newFileFolderPath');
      default:
        return super.getControlValue(key);
    }
  }

  setControlValue(key: string, value: unknown): void | Promise<void> {
    const vault = this.app.vault;
    const text = String(value ?? '').trim();
    switch (key) {
      case 'useWikilinks':
        return vault.setConfig('useMarkdownLinks', !value);
      case 'attachmentMode': {
        const current = this.config<string>('attachmentFolderPath') ?? '/';
        if (value === attachmentMode(current)) return;
        const paths: Record<AttachmentMode, string> = { root: '/', current: './', subfolder: `./${t('file.attachmentFolder.placeholder')}`, folder: t('file.attachmentFolder.placeholder') };
        return vault.setConfig('attachmentFolderPath', paths[value as AttachmentMode] ?? '/');
      }
      case 'attachmentFolder':
        return vault.setConfig('attachmentFolderPath', text.replace(/^\/+|\/+$/g, '') || t('file.attachmentFolder.placeholder'));
      case 'attachmentSubfolder':
        return vault.setConfig('attachmentFolderPath', `./${text.replace(/^[./]+|\/+$/g, '') || t('file.attachmentFolder.placeholder')}`);
      case 'userIgnoreFilters': {
        const lines = String(value ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        // The reference stores `null`, not an empty list, when nothing is excluded.
        return vault.setConfig('userIgnoreFilters', lines.length > 0 ? lines : null);
      }
      case 'newFileFolderPath':
        return vault.setConfig('newFileFolderPath', text.replace(/^\/+|\/+$/g, '') || '/');
      default:
        return super.setControlValue(key, value);
    }
  }
}
