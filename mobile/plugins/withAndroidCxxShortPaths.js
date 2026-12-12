const { withAppBuildGradle, withProjectBuildGradle } = require('expo/config-plugins');

const PROJECT_MARKER = '// LUNA_WINDOWS_CXX_SHORT_STAGING';
const APP_MARKER = '// LUNA_WINDOWS_APP_CXX_SHORT_STAGING';

const PROJECT_SNIPPET = `
${PROJECT_MARKER}
if (System.getProperty("os.name").toLowerCase().contains("windows")) {
  subprojects { subproject ->
    subproject.plugins.withId("com.android.library") {
      subproject.android {
        externalNativeBuild {
          cmake {
            version "3.30.5"
            buildStagingDirectory = file("C:/x/" + Integer.toHexString(subproject.name.hashCode()))
          }
        }
        defaultConfig {
          externalNativeBuild {
            cmake {
              arguments "-DCMAKE_OBJECT_PATH_MAX=140"
            }
          }
        }
      }
    }
  }
}
`;

const APP_SNIPPET = `
    ${APP_MARKER}
    if (System.getProperty("os.name").toLowerCase().contains("windows")) {
        externalNativeBuild {
            cmake {
                version "3.30.5"
                buildStagingDirectory = file("C:/x/a")
            }
        }
        defaultConfig {
            externalNativeBuild {
                cmake {
                    arguments "-DCMAKE_OBJECT_PATH_MAX=140"
                }
            }
        }
    }
`;

/**
 * Keeps CMake/Ninja object and staging paths under Windows' 260-char MAX_PATH
 * limit for React Native New Architecture C++ modules and the app target.
 */
module.exports = function withAndroidCxxShortPaths(config) {
  config = withProjectBuildGradle(config, (modConfig) => {
    if (!modConfig.modResults.contents.includes(PROJECT_MARKER)) {
      modConfig.modResults.contents = `${modConfig.modResults.contents}\n${PROJECT_SNIPPET}`;
    }
    return modConfig;
  });

  config = withAppBuildGradle(config, (modConfig) => {
    if (!modConfig.modResults.contents.includes(APP_MARKER)) {
      modConfig.modResults.contents = modConfig.modResults.contents.replace(
        'android {',
        `android {\n${APP_SNIPPET}`,
      );
    }
    return modConfig;
  });

  return config;
};
