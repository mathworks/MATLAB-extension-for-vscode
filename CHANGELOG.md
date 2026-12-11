# Change Log

All notable changes to the "language-matlab" extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.17] - 2026-12-15

### Added
- Support for previewing plain text live scripts (.m). Open the preview from the editor title bar or using the Open Preview or Open Preview to the Side command.
- Support for basic MATLAB editing in Visual Studio Code for the Web

## [1.3.16] - 2026-11-12

### Fixed
- Applied patches for CVE-2026-34043, CVE-2026-48801, CVE-2026-48988, CVE-2026-59887, CVE-2026-102276, CVE-2026-102277, CVE-2026-102278, and CVE-2026-111759

## [1.3.15] - 2026-10-13

### Fixed
- Resolves issue with connecting to MATLAB R2026b on Apple Silicon. (Addresses [mathworks/MATLAB-extension-for-vscode#354](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/354))

## [1.3.14] - 2026-09-23

### Added
- Inspect variable contents by opening them in a new tab. (Addresses [mathworks/MATLAB-extension-for-vscode#337](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/337))
- Support for controlling automatic test discovery in the Test Explorer, including a new setting to turn off automatic discovery and a **Refresh Tests** button to update tests on demand (Addresses [mathworks/MATLAB-extension-for-vscode#343](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/343))
- Support for using **Ctrl+C** to move to a new prompt without executing the current command in the MATLAB terminal (Addresses [mathworks/MATLAB-extension-for-vscode#278](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/278))
- Support for using **Ctrl+U** to clear the command line in the MATLAB terminal
- Support for block keyword matching that highlights corresponding keywords such as `function`, `end`, `if`, `for`, `while`, and `switch` (Addresses [mathworks/MATLAB-extension-for-vscode#6](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/6))

### Fixed
- Resolves an issue where tests in namespace (`+`) folders were not discovered or run correctly in the Test Explorer (Addresses [mathworks/MATLAB-extension-for-vscode#345](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/345))
- Resolves an issue where pressing **Enter** to evaluate a command that spans multiple lines in the MATLAB terminal truncates the command
- Resolves an issue when completing the "cd" command in the MATLAB terminal (Addresses [mathworks/MATLAB-extension-for-vscode#334](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/334))
- Improved code suggestions when MATLAB is stopped in the debugger (Addresses [mathworks/MATLAB-extension-for-vscode#251](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/251))

## [1.3.13] - 2026-07-28

### Added
- Support for discovering and running MATLAB unit tests (Addresses [mathworks/MATLAB-extension-for-vscode#138](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/138))
- Support for syntax highlighting in the MATLAB terminal (Addresses [mathworks/MATLAB-extension-for-vscode#295](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/295))

### Fixed
- Resolves an issue that prevents MATLAB workspace data from updating when a `clear` command is followed by a long-running operation, such as `figure`. (Addresses [mathworks/MATLAB-extension-for-vscode#332](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/332))
- Prevents starting the MATLAB language server in untrusted workspaces.
- Resolves an issue with telemetry not being reported when extension settings are changed.

## [1.3.12] - 2026-06-15

### Added
- Interactively inspect the MATLAB workspace in the MATLAB view with support for renaming, sorting, and deleting variables (Addresses [mathworks/MATLAB-extension-for-vscode#100](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/100))
- Improved formatting of warnings in output
- Support for the diary command (Addresses [mathworks/MATLAB-extension-for-vscode#186](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/186))
- Support for word-based navigation and editing keyboard shortcuts in the MATLAB Terminal, including Ctrl+Left/Right to move by word, Ctrl+Shift+Left/Right to select by word, and Ctrl+Backspace/Delete to delete words (Addresses [mathworks/MATLAB-extension-for-vscode#249](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/249))

## [1.3.11] - 2026-05-08

### Added
- Support for creating and opening MATLAB projects (Addresses [mathworks/MATLAB-extension-for-vscode#123](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/123))
- Warnings in the MATLAB terminal now appear in yellow (Community contribution from @phmandl)
- Improved contextual syntax highlighting for function and variable names (Community contribution from @Gustaf-C - Addresses [mathworks/MATLAB-extension-for-vscode#45](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/45))

### Fixed
- Resolves an issue with breakpoints in non‑existent files (Addresses [mathworks/MATLAB-extension-for-vscode#312](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/312))
- Resolves an issue affecting the display of the `input` command prompt (Addresses [mathworks/MATLAB-extension-for-vscode#198](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/198))
- Applied patches for CVE-2026-2950, CVE-2026-4800, CVE-2026-33671, CVE-2026-33672, and CVE-2026-33750

## [1.3.10] - 2026-04-02

### Fixed
- Resolves an issue where output is wrapping incorrectly in the MATLAB terminal. (Addresses [mathworks/MATLAB-extension-for-vscode#316](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/316))
- Syntax highlighting improvements (Community contribution from @Gustaf-C)
- Resolves potential memory leaks when the extension is disabled.
- Applied patches for CVE-2026-32141

## [1.3.9] - 2026-03-09

### Added
- Support for displaying wide CJK (Chinese, Japanese, and Korean) characters in the MATLAB terminal. (Addresses [mathworks/MATLAB-extension-for-vscode#266](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/266) and [mathworks/MATLAB-extension-for-vscode#276](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/276))

### Fixed
- Resolves an issue starting MATLAB when the `HOME` environment variable is set to an invalid folder (Addresses [mathworks/MATLAB-extension-for-vscode#164](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/164))
- Resolves an issue with extraneous debug sessions remaining after debugger is exited (Addresses [mathworks/MATLAB-extension-for-vscode#258](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/258))
- Applied patches for CVE-2025-13465, CVE-2025-69873, CVE-2026-2327, CVE-2026-2391, CVE-2026-24001, CVE-2026-25547, CVE-2026-26996, CVE-2026-27601, CVE-2026-27903, and CVE-2026-27904

## [1.3.8] - 2026-01-09

### Added
- Temporarily pause MATLAB execution by clicking the Pause button (Addresses [mathworks/MATLAB-extension-for-vscode#263](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/263))
- Improvements to symbol renaming, symbol highlighting, find references, and go to definitions as a result of advanced MATLAB program file indexing (Addresses [mathworks/MATLAB-extension-for-vscode#94](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/94))
- Default initial MATLAB debugger configuration

### Fixed
- Changes the default value of `MATLAB.defaultEditor` to `true`
- Resolves an issue where the Run button displays an incorrect reason when a file cannot be run (Addresses [mathworks/MATLAB-extension-for-vscode#282](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/282))
- Resolves issues with the `savepath` function by ensuring that MATLAB language server files are not saved to the MATLAB search path (Addresses [mathworks/MATLAB-extension-for-vscode#299](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/299))
- Resolves potential crashes when breakpoints are set
- Applied patches for CVE-2025-15284, CVE-2025-64718, CVE-2025-64756, and CVE-2025-65945

## [1.3.7] - 2025-11-12

### Fixed
- Resolves an issue with the previous version build. Does not include any changes to the extension's code or features.

## [1.3.6] - 2025-10-30

### Fixed
- MATLAB automatically closes after 5 minutes if the connection fails during startup, preventing leaked instances (Addresses [mathworks/MATLAB-extension-for-vscode#241](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/241))
- MATLAB now starts from the primary workspace folder, so that the `pwd` command returns the correct path during startup (Addresses [mathworks/MATLAB-extension-for-vscode#233](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/233))
- Resolves a crash that occurs when suppressing a linting diagnostic on a line with an existing comment (Addresses [mathworks/MATLAB-extension-for-vscode#280](https://github.com/mathworks/MATLAB-extension-for-vscode/issues/280))
- Applied patches for CVE-2025-58751 and CVE-2025-58752

## [1.3.5] - 2025-09-04

### Added
- Support for prewarming graphics to improve the performance of first-time graphics rendering 
- Support for using Visual Studio Code as the default editor when using the MATLAB `edit` and `open` commands
- Support for highlighting all references to a selected function, variable, class, or class property

### Fixed
- Resolves issue where newly saved document contents are ignored during execution
- Resolves issue where section breaks are not displayed and the `Run Section` command does not work until a file is modified for the first time.
- Applied patch for CVE-2025-54798

## [1.3.4] - 2025-07-31

### Added
- Support for running sections in MATLAB code
- Support for formatting a selection
- Display the language server output panel using the `matlab.showLanguageServerOutput` command
- Breadcrumbs and Outline view now include methods, properties, and enumerations for improved navigation

### Fixed
- Applied patches for CVE-2023-44270, CVE-2024-11831, CVE-2025-27789, CVE-2025-30359, CVE-2025-30360, CVE-2025-32996, CVE-2025-48387, and CVE-2025-5889
- Resolves issue where extension stops working after calling `restoredefaultpath`

## [1.3.3] - 2025-05-15

### Added
- Use automatic code completion to complete commands in the MATLAB terminal
- Move the cursor in the MATLAB terminal using `Alt+Click`
- Support for debugging P-coded files when the corresponding source file is available
- Filter the commands in the MATLAB terminal history by entering text in the terminal (Thanks @robertoffmoura!)

### Fixed
- Resolves issues with the MATLAB workspace not updating correctly when switching contexts in the call stack
- Resolves potential crashes when using code completion in files without a .m file extension
- Patches CVE-2024-12905

## [1.3.2] - 2025-03-06

### Fixed
- Resolves errors with adding workspace folders to the MATLAB path on macOS and Linux systems
- Update keyboard shortcut to stop MATLAB execution from `Cmd+C` to `Ctrl+C` on macOS systems

## [1.3.1] - 2025-01-23

### Added
- The extension keeps the MATLAB path in sync with the VS Code workspace, improving code navigation, completions, and execution
- The extension keeps the MATLAB debug workspace in sync with the selected callstack in VS Code

### Fixed
- Changing the default value of `MATLAB.startDebuggerAutomatically` to `false`
- Resolves errors with document formatting when using with MATLAB R2025a
- Resolves errors with execution and debugging when using with MATLAB R2022a

## [1.3.0] - 2024-12-18

### Notice
- This extension no longer supports MATLAB R2021a. To make use of the advanced features of the extension or run and debug MATLAB code, you must have MATLAB R2021b or later installed.

### Added
- Debugging support
- Support for inserting code snippets shipped with MATLAB (requires MATLAB R2025a or later)
- Support for opening additional MATLAB file types (e.g. `.slx`, `.fig`) from the Visual Studio Code context menu (Community contribution from @Gusmano-2-OSU)

### Fixed
- Syntax highlighting improvements (Community contribution from @apozharski)
- Patches CVE-2024-21538, CVE-2024-52798, and CVE-2024-55565

## [1.2.7] - 2024-11-07

### Added
- Visual indication of code sections
- Enable browser-based sign in using the `signIn` setting
- Specify the maximum file size for code analysis using the new `maxFileSizeForAnalysis` setting
- Linting support in untitled files and in MATLAB files with different file extensions

### Fixed
- The `installPath` setting no longer syncs between machines

## [1.2.6] - 2024-09-20

### Fixed
- Patches CVE-2024-4067 and CVE-2024-43788
- Resolves issue preventing code navigation and variable renaming for variables followed by a matrix operation (e.g. `x.^2`)
- Improves syntax highlighting in MATLAB class definitions

## [1.2.5] - 2024-08-16

### Added
- Symbol rename support
- Enable hiding "feature not available" error popups
- Provides context menu option to add selected folder and subfolders to the path

### Fixed
- Leading or trailing whitespace in `installPath` setting is ignored when connecting to MATLAB

## [1.2.4] - 2024-07-12

### Added
- Enable specifying workspace-specific MATLAB install paths
- Improvements to code folding (requires MATLAB R2024b or later)

### Fixed
- Patches CVE-2024-37890
- Allow connection to MATLAB when a single quote appears in the extension installation path
- Resolve error with code navigation when using with MATLAB R2024b
- Various syntax highlighting improvements (Thanks @watermarkhu!)

## [1.2.3] - 2024-06-14

### Notice
- This extension will no longer support MATLAB R2021a in a future release. To make use of the advanced features of the extension or run MATLAB code, you will need to have MATLAB R2021b or later installed.

### Added
- Popups will be shown to inform when the connected MATLAB is not supported by the extension, or if support is planned to be removed in a future update.

### Fixed
- Resolved issue with connecting to Intel MATLAB installation on Apple Silicon machines
- Resolved error if MATLAB process is killed unexpectedly
- Fixed bug where "never" startup timing was ignored

## [1.2.2] - 2024-05-17

### Changed
- Tweaks to telemetry logging

### Fixed
- Resolved packaging failure on Mac
- Resolved connecting to MATLAB in proxy environment

## [1.2.1] - 2024-04-04

### Added
- Extension now works with the New Desktop for MATLAB

### Fixed
- Fixed launching App Designer and Simulink through MATLAB code execution

## [1.2.0] - 2024-03-05

### Added
- Code execution support

### Fixed
- Fixed linting diagnostic suppression with MATLAB R2024a

## [1.1.6] - 2024-01-16

### Fixed
- Enabled language server features in untitled MATLAB files
- Fixed linting with mlint on Windows
- Fixed regression with code navigation when using with MATLAB R2024a

## [1.1.5] - 2023-12-06

### Fixed
- Fixed code navigation when using with MATLAB R2024a
- Handle symbolic link to MATLAB when linting with mlint (Thanks @MoetaYuko!)
- Handle maca64 architecture when linting with mlint (Thanks @tiagovla!)

## [1.1.4] - 2023-10-16

### Added
- Outline now includes section headers

## [1.1.3] - 2023-09-13

### Fixed
- Fixed issue connecting to MATLAB with Visual Studio Code version 1.82 and later

## [1.1.2] - 2023-08-14

### Fixed

- Patched CVE-2023-26136 and CVE-2022-25883
- Added missing file icon for MATLAB files

## [1.1.1] - 2023-07-10

### Fixed

- Diagnostic suppression should be placed at correct location when '%' is contained within string
- Improved navigation to files inside MATLAB packages within the VS Code workspace but not on the MATLAB path
- Prevented navigation to private/local functions from other files
- MATLAB sign-in is no longer blocked on Windows

## [1.1.0] - 2023-06-05

### Added
- Document symbol and outline support

### Fixed

- Prevent packaging of .github folder into extension
- Code folding no longer matches `end` when used in strings, comments, and to denote the end of a matrix

## [1.0.2] - 2023-05-05

### Fixed

- Update `vsce` to to `@vscode/vsce` to resolve [CVE-2023-0842](https://nvd.nist.gov/vuln/detail/CVE-2023-0842)

## [1.0.1] - 2023-04-27

### Changed

- Updated display name from "MATLAB (MathWorks)" to "MATLAB"

## [1.0.0] - 2023-04-26

- Initial Release

### Added

- Syntax Highlighting (via [MATLAB Language grammar](https://github.com/mathworks/MATLAB-Language-grammar))
- Snippets
- Other language support features (via [MATLAB language server](https://github.com/mathworks/MATLAB-language-server))
