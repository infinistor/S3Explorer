# S3 Explorer

**English** | [한국어](README.ko.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

A desktop app for browsing and managing buckets and files on AWS S3 and S3-compatible storage.
Move between folders the way you would in a file manager, upload and download files, and configure buckets, all from one window.

- Platforms: Windows 10/11, Rocky Linux 10 or later
- UI languages: English, Korean, Japanese, Simplified Chinese, Traditional Chinese
- **[Download the latest release](https://github.com/infinistor/S3Explorer/releases/latest)** · [All releases](https://github.com/infinistor/S3Explorer/releases)
- For building and development, see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (Korean).

![Browsing a folder with an image file shown in the preview panel](docs/images/explorer.png)

## Installation

Download the file for your OS from the Assets of the [latest release](https://github.com/infinistor/S3Explorer/releases/latest).

| OS | Type | File |
|---|---|---|
| Windows | Installer | `S3Explorer-<version>-setup.exe` |
| Windows | Portable | `S3Explorer-<version>.exe` |
| Rocky Linux 10 | RPM | `s3-explorer-<base version>-<commit count>.x86_64.rpm` |
| Rocky Linux 10 | Executable | `s3-explorer-<version>` |

Pick whichever you prefer. Both store connections and settings in the same place, so you can switch between them at any time.
The app version is shown at the top of the window (for example `v1.0.0-23-24ed2925`).

### Windows

- **Installer**: run `S3Explorer-<version>-setup.exe`.
  - Installs for the current user only, without administrator rights (`%LOCALAPPDATA%\Programs\S3 Explorer`).
  - Adds Start menu and desktop shortcuts. Uninstall from Settings → Apps.
  - Installs the WebView2 runtime if the PC doesn't have it.
  - To update, close the app and run the new installer over the old one.
- **Portable**: put `S3Explorer-<version>.exe` anywhere and run it. To update, replace the file.
  - Requires the WebView2 runtime, which comes with Windows 11 and up-to-date Windows 10.
- If SmartScreen warns you on first launch, click **More info** → **Run anyway**.

### Rocky Linux 10

The rendering engine (WebKitGTK 6.0) is in the EPEL repository, so enable EPEL once:

```sh
sudo dnf install epel-release
```

- **RPM**: installing the RPM also installs its dependencies and adds "S3 Explorer" to the application menu. From a terminal, run `s3-explorer`.

  ```sh
  sudo dnf install ./s3-explorer-<base version>-<commit count>.x86_64.rpm
  ```

  Update by installing a newer RPM the same way. Uninstall with `sudo dnf remove s3-explorer`.
- **Executable**: install the dependencies, then run the file.

  ```sh
  sudo dnf install gtk4 webkitgtk6.0

  chmod +x s3-explorer-<version>
  ./s3-explorer-<version>
  ```

- Secret keys are stored in the GNOME Keyring. If the keyring isn't available, the app keeps them only while it is running and tells you so.
- If the window is blank on an NVIDIA GPU, run `WEBKIT_DISABLE_DMABUF_RENDERER=1 s3-explorer`. The app normally handles this automatically.

## Adding a connection

Click **New connection** in the left sidebar, enter the connection details, check them with **Test connection**, and save.
Click a connection to list its buckets on the right. The connection menu (⋯) has **Edit** and **Delete**.

If you have many connections, group them into folders.

- Create a folder with the folder button next to **Connections**, then drag connections onto it. You can also use **Move to folder** in the connection menu (⋯) or the **Folder** field in the connection editor.
- Drag connections and folders to reorder them. Drop a connection on the empty space at the bottom of the list to take it out of its folder. Press Esc while dragging to cancel.
- Click a folder to collapse or expand it. Rename or delete it from the folder menu (⋯). Deleting a folder keeps its connections and moves them out of the folder.

| Field | Description |
|---|---|
| Type | AWS S3 or S3-compatible storage |
| Endpoint URL | The server address. If you leave out `http://` or `https://`, the app adds it (https for port 443 and AWS, http otherwise). Leave empty for AWS S3 |
| Region | For S3-compatible storage, any value such as `us-east-1` usually works |
| Use path-style addressing | Sends requests as `host/bucket/key`. Most S3-compatible storage needs this |
| Authentication | Access key and secret key, or an AWS profile (`~/.aws/credentials`) |
| Custom CA certificate | A PEM file for HTTPS endpoints signed by a private CA |
| Skip TLS certificate verification | For self-signed certificates. Not recommended |
| Proxy | Environment variables (`HTTPS_PROXY`, etc.) / None / Custom |
| Request checksums | Defaults to "Only when required". Keep this setting if uploads fail on S3-compatible storage |

## Browsing

- Double-click a bucket or folder to open it. Click any part of the path at the top to jump up.
- Sort by name, size, last modified or storage class, and use the filter box to find items by name in the current folder.
- Folders with many objects load 1,000 at a time. Click **Stop** to pause and **Continue loading** to resume.
- Select an item and click **Show details** to see bucket or file information on the right (or at the bottom).
- **Tabs**: keep several locations open in tabs. Right-click a bucket or folder → **Open in new tab**, or middle-click a connection in the sidebar.

### Keyboard shortcuts

| Key | Action |
|---|---|
| Alt+← / Alt+→ (mouse back/forward buttons) | Back / Forward |
| Alt+↑ | Parent folder |
| F5 | Refresh |
| Ctrl+click / Shift+click / Ctrl+A | Select multiple items |
| Delete | Delete the selection (in the bucket list, the selected bucket) |
| F2 | Rename |
| Ctrl+T / Ctrl+W | New tab / Close tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next tab / Previous tab |

## Uploading and downloading

- **Upload**: **Upload** → **Upload files…** or **Upload folders…**, or drag files and folders onto the window. Uploads start right away, without a confirmation dialog.
- **Download**: select items, click **Download**, and choose a destination folder. Folders are downloaded with everything in them.
- The transfer panel at the bottom shows progress, speed and time remaining. You can cancel transfers and retry failed ones.
- Large files are split into parts and sent in parallel. Downloads are written to a temporary `.s3x-partial` file and renamed when complete.
- Closing the window during a transfer asks for confirmation.

## Managing files and folders

Use the **Actions** menu in the toolbar or right-click an item.

- New folder, rename, copy and move (also to another bucket or another connection), delete (folders are deleted with their contents)
  - Copying or moving to another connection streams the data through your PC (no temporary files are left behind), so the speed depends on your network. Content headers and user metadata are copied; storage class, encryption, tags and ACLs follow the destination bucket's defaults.
- Preview: with the details panel open, selecting a file shows its contents at the top of the panel. Press Space or right-click → **Preview** for a larger view.
  - Supports images (PNG, JPG, GIF, WebP, SVG, …), PDF, and text (logs, CSV, JSON, source code, …; UTF-8 and EUC-KR). Other files can be opened with **View as text**.
  - Previews are kept in memory, never saved to disk. Text loads the first 1 MiB, and **Show more** loads the rest. Images and PDFs larger than the configured limit (20 MiB by default) load only when you click **Show anyway**.
- Object info: view metadata, tags, storage class, encryption, Object Lock and ACLs, and change each with **Edit**.
- Presigned URLs: create a download link valid for 15 minutes to 7 days and copy it.
- Change storage class: for a file or a whole folder. Note that GLACIER and DEEP_ARCHIVE objects must be restored before they can be read.
- Copy S3 URI

### Versioning

Available on buckets with versioning enabled.

- **Version history…**: list a file's versions, then download a version, restore it as the current one, or delete it permanently.
- **Deleted items…**: find files deleted under the current location and restore the ones you choose.
- **Show versions** (toolbar switch): list every object in the current folder with its previous versions and delete markers underneath, loading more as you scroll down. Right-click a version to download it, restore it, or delete it permanently. While versions are shown, deleting a file deletes that version permanently, and folders can't be deleted; instead, right-click a folder and choose **Permanently delete all versions…** (you type the folder name to confirm, and it runs in the transfer panel).

## Managing buckets

- Create buckets with **Create bucket** in the bucket list. Delete one with **Delete bucket**, the Delete key, or right-click → **Delete bucket…**. A bucket that isn't empty must be emptied first.
- Select a bucket and open the details panel to view and change its configuration:
  - Versioning (enable / suspend), default encryption, Object Lock, Block Public Access, tags
  - Lifecycle, replication, inventory and CORS rules: add, edit and delete rules in a list view
  - Bucket policy: edit as JSON (same format as the AWS CLI output, validated before saving)
  - Server access logging
  - Permissions (ACL) and Object Ownership: grant permissions by user ID, group or email, or pick a canned ACL. With Object Ownership set to "ACLs disabled", ACLs are ignored and access is controlled by the bucket policy alone; if grants other than the owner's remain, they are reset to private (owner only) when you save.
  - Static website hosting: set index and error documents and redirection rules, or redirect all requests to another host. For AWS connections the website endpoint is shown.
  - Event notifications: notify an SNS topic, SQS queue or Lambda function when objects are created or deleted, optionally filtered by prefix and suffix, or send all events to EventBridge.
- **Incomplete uploads**: find and clean up multipart uploads that never finished. They keep taking up storage until removed.
- Settings the storage doesn't support show as "Not configured", or saving them reports that they aren't supported.

![Bucket details (versioning, default encryption, …) shown from the bucket list](docs/images/bucket-info.png)

## Settings and request log

Open **Settings** at the top right of the window to change:

- Language: Follow system language / 한국어 / English / 日本語 / 简体中文 / 繁體中文. If the system language isn't one of these, English is used. Changes apply immediately; open tabs and transfers are kept.
- Number of files transferred at once, parts per file, and part size
- When a file with the same name exists: Overwrite / Skip / Save under a new name (`file (1).txt`). Uploads use this choice directly; in the download, copy and move dialogs it is the initial choice.
- Details panel position: Right / Bottom
- Preview: show as soon as a file is selected, or only after clicking **Preview**; size limit for automatic image and PDF previews. AWS charges for data transferred, so switch to on-click previews if that matters.

**Request log** shows the S3 requests the app sent and their responses (status, error code, headers), up to the latest 2,000. Use it to troubleshoot connection problems.
Sensitive values such as signatures and keys are masked, and the log is cleared when the app exits.

## Where data is stored

| What | Windows | Linux |
|---|---|---|
| Connections (including folders and order) | `%AppData%\S3Explorer\profiles.json` | `~/.config/S3Explorer/profiles.json` |
| App settings | `%AppData%\S3Explorer\settings.json` | `~/.config/S3Explorer/settings.json` |
| Secret keys | Windows Credential Manager (entries named `S3 Explorer:…`) | GNOME Keyring |

To move to another PC, copy the two files and re-enter the secret key of each connection.

## License

You may use this software under either of the two licenses below, whichever fits your use. The full text is in [LICENSE.md](LICENSE.md).

| License | For | You may |
|---|---|---|
| [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) | Personal study and hobby projects, schools, nonprofits, public institutions and other noncommercial purposes | Use, modify and share |
| [PolyForm Internal Use 1.0.0](https://polyformproject.org/licenses/internal-use/1.0.0) | Internal business use at a company of any size | Use and modify (no redistribution) |

- To sell it, ship it in a commercial product or service, or distribute it outside your company, please contact us.
- When sharing it for noncommercial purposes, include the license text (or its URL) and the notice below.

```
Required Notice: Copyright (c) 2026 pspace (https://github.com/infinistor/S3Explorer)
```

Licenses of the open-source components included in the app are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
