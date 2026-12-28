/**
 * The environments, and the version line.
 *
 * These are the values that decide which backend a screen in a venue talks to and which build
 * it says it is, and nothing downstream validates either -- a wrong base URL just fails to
 * activate, a wrong version line just misreports. So they are pinned against the Android
 * flavours they were ported from, and against the manifest they are generated out of.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BUILD_LABEL,
  CURRENT,
  type EnvironmentConfig,
  PRODUCTION,
  SANDBOX,
  STAGING,
} from '../config.ts';
import { BUILD_ENVIRONMENT, VERSION_CODE, VERSION_NAME } from '../buildEnv.ts';

// Relative to the working directory: `npm run test:logic` runs from the project root, which
// is where manifest.toml lives. Not resolved from import.meta.url -- this tsconfig's module
// setting has no import.meta -- and the runner is only ever started by that script.
const MANIFEST = readFileSync('manifest.toml', 'utf8');

const ALL: EnvironmentConfig[] = [PRODUCTION, STAGING, SANDBOX];

describe('the environments', () => {
  test('the base URLs are the Android flavours\' BuildConfig.BASE_URL, unchanged', () => {
    assert.equal(PRODUCTION.baseUrl, 'https://birrung.com.au/');
    assert.equal(STAGING.baseUrl, 'https://staging.birrung.com.au/');
    assert.equal(SANDBOX.baseUrl, 'https://sandbox.birrung.com.au/');
  });

  test('every base URL keeps its trailing slash', () => {
    // ServerURL appends "/endpoint" on Android, so the live URLs have always carried a double
    // slash and the backend expects them that way. Dropping it here would change every call.
    for (const e of ALL) assert.ok(e.baseUrl.endsWith('/'), e.name);
  });

  test('the speed readout is off in production and on in the test environments', () => {
    assert.equal(PRODUCTION.showNetStats, false);
    assert.equal(STAGING.showNetStats, true);
    assert.equal(SANDBOX.showNetStats, true);
  });

  test('the labels are the flavours\' appLabel placeholders', () => {
    assert.equal(PRODUCTION.label, 'Birrung');
    assert.equal(STAGING.label, 'Birrung Staging');
    assert.equal(SANDBOX.label, 'Birrung Sandbox');
  });

  test('the generated choice selects a real environment', () => {
    assert.ok(ALL.some(e => e.name === BUILD_ENVIRONMENT), BUILD_ENVIRONMENT);
    assert.equal(CURRENT.name, BUILD_ENVIRONMENT);
  });

  test('the manifest title matches the environment the build is configured for', () => {
    // scripts/configure.mjs writes both. If they disagree, a screen says one thing on the
    // launcher and talks to another backend.
    assert.ok(
      MANIFEST.includes('title = "' + CURRENT.label + '"'),
      'manifest title should be ' + CURRENT.label,
    );
  });
});

describe('the version line', () => {
  test('it reads back out of the manifest, not out of a second copy', () => {
    assert.ok(MANIFEST.includes('version = "' + VERSION_NAME + '"'), VERSION_NAME);
    assert.ok(MANIFEST.includes('build-number = ' + VERSION_CODE), VERSION_CODE);
  });

  test('it is SignagePlayerActivity\'s string, separator included', () => {
    // versionInfo.setText("Version " + pInfo.versionName + "   •   Build " + code);
    assert.equal(BUILD_LABEL, 'Version ' + VERSION_NAME + '   •   Build ' + VERSION_CODE);
    assert.match(BUILD_LABEL, /^Version \d+\.\d+\.\d+ {3}• {3}Build \d+$/);
  });

  test('the build number follows the Android M YY MM DD B S scheme', () => {
    // M YY MM DD B S, nine digits. Note that M is 1 while the versionName's major is 2: that
    // is how the Android project has it (versionCode 126121915, versionName "2.0.3"), despite
    // its own comment saying the two match, so it is carried across as-is rather than
    // "corrected" -- the backend compares build numbers between releases and a jump to 2 would
    // be a silent, one-way change.
    assert.equal(VERSION_CODE.length, 9, VERSION_CODE);
    assert.match(VERSION_CODE, /^\d{9}$/);
    assert.ok(VERSION_NAME.split('.').length === 3, VERSION_NAME);
    const month = Number(VERSION_CODE.slice(3, 5));
    const day = Number(VERSION_CODE.slice(5, 7));
    assert.ok(month >= 1 && month <= 12, 'month ' + month);
    assert.ok(day >= 1 && day <= 31, 'day ' + day);
    // An int32 field in the package, as versionCode is on Android.
    assert.ok(Number(VERSION_CODE) < 2_147_483_647);
  });
});

describe('the package manifest', () => {
  test('it declares the icon at the path and keyword Vega requires', () => {
    assert.ok(MANIFEST.includes('icon = "@image/app_icon.png"'));
  });

  test('the icon file is a 512x512 PNG under 1MB, as the manifest docs require', () => {
    const png = readFileSync('assets/image/app_icon.png');
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    // IHDR width and height, big-endian, at the fixed offsets of a PNG header.
    assert.equal(png.readUInt32BE(16), 512);
    assert.equal(png.readUInt32BE(20), 512);
    assert.ok(png.length < 1024 * 1024, png.length + ' bytes');
  });
});
