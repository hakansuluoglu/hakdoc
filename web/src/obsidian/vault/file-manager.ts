// @skeleton — generated from the public obsidian typings; replace this file's body when implementing and delete this line.
import type * as O from 'obsidian';
import { notImplemented } from '../not-implemented';

export class FileManager implements O.FileManager {
  getNewFileParent(sourcePath: string, newFilePath?: string): O.TFolder {
    throw notImplemented('FileManager.getNewFileParent');
  }
  createNewNote(options?: O.NewNoteOptions): Promise<O.TFile> {
    throw notImplemented('FileManager.createNewNote');
  }
  renameFile(file: O.TAbstractFile, newPath: string): Promise<void> {
    throw notImplemented('FileManager.renameFile');
  }
  promptForDeletion(file: O.TAbstractFile): Promise<boolean> {
    throw notImplemented('FileManager.promptForDeletion');
  }
  trashFile(file: O.TAbstractFile): Promise<boolean> {
    throw notImplemented('FileManager.trashFile');
  }
  generateMarkdownLink(file: O.TFile, sourcePath: string, subpath?: string, alias?: string): string {
    throw notImplemented('FileManager.generateMarkdownLink');
  }
  processFrontMatter(file: O.TFile, fn: (frontmatter: any) => void, options?: O.DataWriteOptions): Promise<void> {
    throw notImplemented('FileManager.processFrontMatter');
  }
  getAvailablePathForAttachment(filename: string, sourcePath?: string): Promise<string> {
    throw notImplemented('FileManager.getAvailablePathForAttachment');
  }
}
