// metadata/ registers nothing into the app's registries (design/seams.md §2.4): the built-in
// property widgets are put into `registeredTypeWidgets` by the `MetadataTypeManager` constructor,
// and the cache has no view types, commands or protocol actions. The registrar exists so that the
// composition module can treat every owner alike.
import type { BuiltinRegistrar } from '../internal';

export const registerBuiltins: BuiltinRegistrar = () => {};
