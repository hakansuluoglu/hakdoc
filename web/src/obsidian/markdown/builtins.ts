import type * as I from '../internal';
import { registerMediaEmbeds } from './embeds';
import { registerBuiltinPostProcessors } from './post-processors';

/**
 * markdown/'s built-in registrar (design/seams.md §2.4): embed creators for the image, audio, video
 * and PDF extensions. The twelve built-in post-processors are registered when `markdown/renderer`
 * is evaluated; calling the registration again here is a no-op that makes the order explicit for a
 * registry that was emptied. The `md` embed creator belongs to editor/.
 */
export const registerBuiltins: I.MarkdownBuiltins = (app) => {
  registerBuiltinPostProcessors();
  registerMediaEmbeds(app.embedRegistry);
};
