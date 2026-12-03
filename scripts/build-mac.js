#!/usr/bin/env node
// Builds the Mac app with electron-builder, signed with a local code signing
// certificate when the keychain has one. An ad-hoc signed app gets a new
// identity with every build, so macOS forgets the permissions granted to it
// (microphone, folders); a build signed with the same certificate keeps them.
//
// The certificate is a self-signed one named LOCAL_IDENTITY, made once in the
// login keychain and trusted for code signing. Without it, or when CSC_NAME
// or CSC_LINK is set (CI), electron-builder signs as it would otherwise.
// Arguments are passed on to electron-builder (e.g. --arm64).

const { execFileSync, spawnSync } = require('child_process');

const LOCAL_IDENTITY = 'Switchboard Local Signing';

function hasIdentity(name) {
  try {
    const out = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    return out.includes(`"${name}"`);
  } catch {
    return false;
  }
}

const env = { ...process.env };
if (!env.CSC_NAME && !env.CSC_LINK && hasIdentity(LOCAL_IDENTITY)) {
  env.CSC_NAME = LOCAL_IDENTITY;
  console.log(`Signing with the local certificate "${LOCAL_IDENTITY}".`);
}

const bin = require.resolve('electron-builder/cli.js');
const result = spawnSync(process.execPath, [bin, '--mac', ...process.argv.slice(2)], { env, stdio: 'inherit' });
process.exit(result.status ?? 1);
