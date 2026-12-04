# espos-nmea-gateway

NMEA to Wi-Fi gateway firmware on espOS. Today it bridges NMEA 2000: CAN
frames off the bus, out over TCP in candump format for signalk-server, and
back onto the bus. NMEA 0183 over a UART is planned as an option beside it,
so one firmware serves whichever bus a boat has. The bus
code is espOS's `espos_n2k` component (the `espos/` submodule); this repo
picks the pins, the components and the partition table per chip.

## Rules

- **Fixes to the bus, WiFi, config, OTA or the web UI belong in espOS**, with
  a host test where the logic is testable. Merge there first, then bump the
  submodule here. A workaround here names the espOS issue and goes when the
  bump lands.
- **The gateway decodes nothing.** PGN decoding stays in canboat on the server.
- **Pins come from the `can` settings**, with per-chip defaults in
  `main/Kconfig.projbuild`. A pin the flash or PSRAM uses must stay refused:
  routing CAN onto it crashes the device at every boot.
- **Partition tables are fixed at the first USB flash.** OTA never rewrites
  them, so a change reaches only newly flashed boards.
- **Build through `scripts/build.sh`** (espOS's locked, nice'd wrapper), one
  build directory per target. Zero warnings.
- **Never commit boat configuration** (WiFi credentials, server addresses) or
  the signing key. Site config lives in NVS.

## Conventions

- Angular conventional commits and PR titles, `type(scope): subject`, subject
  lower case, at most 50 characters. PR titles become the release notes:
  release-please uses the notes GitHub generates, each PR with its author and
  link, sorted by the label `scripts/label_by_title.sh` sets from the title's
  type (`.github/release.yml`); `label-by-title.yml` runs it on each PR, and
  `release-please.yml` on a fork's PR after the merge. Only feat, fix, perf,
  refactor, revert, a breaking change or a `Release-As:` footer refreshes the
  release PR; after a change to the release configuration, run
  `release-please.yml` by hand. Mark a breaking change with `!` in the PR
  title: the squash commit carries the branch commits, not the PR
  description, so a `BREAKING CHANGE:` footer written only there labels the
  PR but never bumps the major.
- Branch names `feat/…`, `fix/…`, `docs/…`; never commit to `main`.
- No AI attribution anywhere: no Co-Authored-By, no "Generated with".
- No version bumps or tags by hand; release-please cuts releases.
- Squash-merge every PR, the release PR included. release-please reads a
  merge commit and the branch commits under it as separate changes, so a
  merge commit lists the change twice and without its PR number.
- Comments say why, not what.
