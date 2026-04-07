# Changelog

## [1.0.0] - 2026-04-07

### Added
- Initial stable release

## [0.0.8] - 2026-04-07

### Added
- Proper directory hierarchy support: subdirectories inside PTX archives are shown as collapsible folder nodes
- Recursive embedded PTX extraction: PTX files nested inside directories (e.g. `subdir/embedded.ptx`) are fully traversed and displayed with correct nesting
- Distinct icons for plain directories (folder) vs embedded PTX archives (archive)

### Changed
- Default mode changed to `direct` — simple single-OTX archives open silently without showing the panel
- Panel is forced automatically when archive contains more than one OTX file or any embedded PTX

### Removed
- `.map` files are no longer shown (binary format with no available parser)

## [0.0.7] - 2026-04-07

### Added
- `ptxPreview.mode` setting (`direct` / `panel`)
- Auto-upgrade to panel mode when archive is complex

## [0.0.6] - 2026-04-07

### Added
- Activity-bar icon is now hidden until the first PTX file is opened (`when` clause on the view)

## [0.0.5] - 2026-04-07

### Added
- Custom activity-bar view container (dedicated icon, like GitHub PR or Python Testing panels)
- Tree view with collapsible nodes for archive contents

## [0.0.4] - 2026-04-07

### Fixed
- OTX files opened from PTX archives are now fully read-only (uses a virtual `FileSystemProvider` with `isReadonly: true`); VS Code no longer prompts to save on close

## [0.0.1] - 2026-04-07

### Added
- Initial release: open OTX files from PTX archives via context menu
