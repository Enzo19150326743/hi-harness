const { copyFile, mkdir } = require('node:fs/promises');
const path = require('node:path');
const { IOSConfig, withXcodeProject } = require('expo/config-plugins');

// APNs resolves loc-key in the main bundle, even when React Native isn't running.
module.exports = function withPushLocales(config) {
  return withXcodeProject(config, async (mod) => {
    const { platformProjectRoot, projectName } = mod.modRequest;
    const project = mod.modResults;
    const filename = 'Localizable.strings';
    for (const locale of ['en', 'zh-Hans']) {
      const folder = locale + '.lproj';
      const groupName = projectName + '/Supporting/' + folder;
      const dest = path.join(platformProjectRoot, groupName);
      await mkdir(dest, { recursive: true });
      await copyFile(
        path.join(__dirname, 'push-locales', folder, filename),
        path.join(dest, filename),
      );
      project.addKnownRegion(locale);
      const group = IOSConfig.XcodeUtils.ensureGroupRecursively(project, groupName);
      if (!group.children.some(({ comment }) => comment === filename)) {
        IOSConfig.XcodeUtils.addResourceFileToGroup({
          filepath: path.join(folder, filename),
          groupName,
          project,
          isBuildFile: true,
        });
      }
    }
    return mod;
  });
};
