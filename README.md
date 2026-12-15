# ViewCountRestorer

Brings the view count back to posts in your X feed, so you don't have to open each post to see how many views it has.

The count appears in each post's action bar, right after the like button. Hover over it to see the exact number.

## Install

1. Download the latest `.zip` from [Releases](https://github.com/K4SDev/ViewCountRestorer/releases) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.
4. Reload x.com.

Works in Chrome and other Chromium-based browsers (Edge, Brave, Opera, Vivaldi).

### Updating

Download the new release, replace the files in your folder, then click the reload icon on the extension in `chrome://extensions` and reload x.com.

## How it works

X still sends each post's view count to your browser along with the feed. It just doesn't display it anymore. The extension picks up those counts as the feed loads and adds them back to each post.

- No permissions requested
- Nothing is collected, stored or sent anywhere
- Only runs on `x.com` and `twitter.com`

## Troubleshooting

If no counts show up, X may have changed something on their end. Scroll your feed a bit, open DevTools (F12) → Console, and run:

```js
__xvc.report()
```

This copies a short report to your clipboard. Open an [issue](https://github.com/K4SDev/ViewCountRestorer/issues) and paste it in.

## Disclaimer

Not affiliated with or endorsed by X Corp.

## License

[MIT](LICENSE)
