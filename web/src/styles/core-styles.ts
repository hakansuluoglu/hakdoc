// The feature stylesheets of the core plugins (styles/core/*.css). They are imported from their own
// module, after styles/index.css, so that they come AFTER the shared rules in the built stylesheet:
// a glob import placed in the same module as the shared stylesheet is hoisted above it.
import.meta.glob('./core/*.css', { eager: true });
