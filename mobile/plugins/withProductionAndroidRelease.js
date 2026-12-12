const {
  withAppBuildGradle,
  withGradleProperties,
  withStringsXml,
  withDangerousMod,
} = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const RELEASE_SIGNING_MARKER = '// LUNA_RELEASE_SIGNING_CONFIG';
const PROGUARD_MARKER = '# LUNA_PHASE9_KEEP_RULES';

const RELEASE_SIGNING_SNIPPET = `
        ${RELEASE_SIGNING_MARKER}
        release {
            def storePath = System.getenv("LUNA_UPLOAD_STORE_FILE") ?: findProperty("LUNA_UPLOAD_STORE_FILE")
            if (storePath != null && !storePath.toString().trim().isEmpty()) {
                storeFile file(storePath.toString())
                storePassword(System.getenv("LUNA_UPLOAD_STORE_PASSWORD") ?: findProperty("LUNA_UPLOAD_STORE_PASSWORD") ?: "")
                keyAlias(System.getenv("LUNA_UPLOAD_KEY_ALIAS") ?: findProperty("LUNA_UPLOAD_KEY_ALIAS") ?: "luna-release")
                keyPassword(System.getenv("LUNA_UPLOAD_KEY_PASSWORD") ?: findProperty("LUNA_UPLOAD_KEY_PASSWORD") ?: "")
            } else {
                // Fallback only for local pre-release verification; never ship debug-signed APKs to production.
                storeFile file('debug.keystore')
                storePassword 'android'
                keyAlias 'androiddebugkey'
                keyPassword 'android'
            }
        }
`;

const PROGUARD_RULES = `
${PROGUARD_MARKER}
-keep class ai.onnxruntime.** { *; }
-dontwarn ai.onnxruntime.**
-keep class expo.modules.lunavoice.** { *; }
-keep class expo.modules.lunabackground.** { *; }
-keep class androidx.work.** { *; }
`;

function setGradleProperty(props, key, value) {
  const existing = props.find((item) => item.type === 'property' && item.key === key);
  if (existing) {
    existing.value = String(value);
  } else {
    props.push({ type: 'property', key, value: String(value) });
  }
}

/**
 * Configures production Android release packaging, R8/resource shrinking,
 * ONNX Runtime ProGuard rules, legacy compressed native library packaging,
 * and env-driven release keystore signing without storing secrets in Git.
 */
module.exports = function withProductionAndroidRelease(config) {
  config = withGradleProperties(config, (mod) => {
    setGradleProperty(mod.modResults, 'android.enableMinifyInReleaseBuilds', 'true');
    setGradleProperty(mod.modResults, 'android.enableShrinkResourcesInReleaseBuilds', 'true');
    setGradleProperty(mod.modResults, 'android.enablePngCrunchInReleaseBuilds', 'true');
    setGradleProperty(mod.modResults, 'expo.useLegacyPackaging', 'true');
    return mod;
  });

  config = withStringsXml(config, (mod) => {
    const strings = mod.modResults.resources.string || [];
    const appName = strings.find((s) => s.$?.name === 'app_name');
    if (appName) {
      appName._ = 'LUNA';
    }
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;

    if (!contents.includes(RELEASE_SIGNING_MARKER)) {
      contents = contents.replace(
        /signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\}\s*\}/m,
        (match) => match.slice(0, -1) + RELEASE_SIGNING_SNIPPET + '    }',
      );
      contents = contents.replace(
        /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug/m,
        '$1signingConfigs.release',
      );
    }

    mod.modResults.contents = contents;
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const proguardPath = path.join(mod.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(proguardPath)) {
        const current = fs.readFileSync(proguardPath, 'utf8');
        if (!current.includes(PROGUARD_MARKER)) {
          fs.writeFileSync(proguardPath, `${current.trimEnd()}\n${PROGUARD_RULES}`, 'utf8');
        }
      }
      return mod;
    },
  ]);

  return config;
};
