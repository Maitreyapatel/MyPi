// The platform part of a release archive's name: mypi-<version>-<os>-<arch>.tar.gz.
// An archive carries native modules for the machine that built it, so the name comes from that
// machine and nothing is cross-built: the macOS archive is built on a Mac (Apple silicon; Intel
// Macs are not supported). scripts/install.sh derives the same names from `uname`.
export const RELEASE_PLATFORMS = ['linux-x64', 'darwin-arm64'];
export function releasePlatform(platform = process.platform, arch = process.arch) {
  const name = `${platform}-${arch}`;
  if (!RELEASE_PLATFORMS.includes(name))
    throw new Error(
      `MyPi archives are built on ${RELEASE_PLATFORMS.join(', ')}; this machine is ${name}.`,
    );
  return name;
}
