# Feature stylesheets

One file per core feature (`<core plugin id>.css`, `shell.css`, …). `main.ts` imports every `*.css`
in this folder after `styles/index.css`, in file-name order, so a feature adds its styles by adding a
file here and nothing else has to be edited. Rules use only the custom properties defined by the
token files of the parent folder.
