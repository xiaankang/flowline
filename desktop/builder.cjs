const { devDependencies } = require('./package.json');

// Build exclusively from the staged application. The checkout may contain
// credentials, test profiles, databases and private backups.
module.exports = {
  appId: 'io.github.xiaankang.flowline',
  productName: 'Flowline',
  directories: { app: 'stage', output: 'out', buildResources: 'icons' },
  electronVersion: devDependencies.electron,
  ...(process.env.FLOWLINE_ELECTRON_DIST ? { electronDist: process.env.FLOWLINE_ELECTRON_DIST } : {}),
  asar: true,
  npmRebuild: false,
  publish: null,
  mac: {
    artifactName: 'Flowline-${version}-macOS-${arch}.${ext}',
    icon: 'icons/app.icns',
    category: 'public.app-category.productivity',
    identity: '-',
    hardenedRuntime: false,
    notarize: false,
  },
  dmg: { sign: false, title: 'Flowline ${version} (${arch})' },
  win: {
    artifactName: 'Flowline-${version}-Windows-${arch}-Setup.${ext}',
    icon: 'icons/app.ico',
  },
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, createDesktopShortcut: true },
};
