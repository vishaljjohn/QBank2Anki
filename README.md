# QBank2Anki

A Chrome extension that shows the Anki cards matching the question you're on, right next to the question ID.

## What it does

When I miss a question, I want the Anki cards that cover it right away. QBank2Anki puts an "Open in Anki" link next to the question ID on most question banks (UWorld and others), with a count of your matching AnKing cards. Hover over it and a preview pops up: each card's text with the answer highlighted, its Extra section, the Sketchy images on that card, and whether it's new or suspended. Suspend or unsuspend one card or all of them, move a card to another deck, click a note to jump to it in Anki, or open them all in Anki's browser.

## Features

- An Anki button with the number of matching cards next to every question ID.
- Hover preview with the answer highlighted, an expandable Extra section, each card's status, and its deck.
- Sketchy images shown in the preview (you can also press S while reviewing a question to see them in a panel).
- Suspend or unsuspend one card or all of them, move a card to another deck, and filter the preview by status or flag.
- Click a note to open it in Anki, or use "Open all in Anki" to see every card in the browser.
- Fast: one search per question, and the neighboring questions are preloaded.
- Works with the AnKing question bank tags for Step 1, 2, or 3.
- Nothing is saved to disk. Card data only lives in memory while Chrome is open.

## Requirements

- Google Chrome
- Anki desktop, open while you study
- The [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on (code `2055492159`)
- An AnKing deck with the question bank tags (for example `#AK_Step2_v12::#UWorld::4136`)

## Install

1. Download the zip from the [latest release](https://github.com/vishaljjohn/QBank2Anki/releases/latest) and unzip it (or clone this repo).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped `QBank2Anki` folder.
4. Install AnkiConnect in Anki (Tools, Add-ons, Get Add-ons, paste the code above) and restart Anki.
5. Let the question bank talk to AnkiConnect. In Anki go to Tools, Add-ons, select AnkiConnect, click **Config**, and add the site to `webCorsOriginList`, for example:

```json
"webCorsOriginList": ["http://localhost", "https://apps.uworld.com"]
```

Restart Anki after saving. AnkiConnect listens on `http://localhost:8765`, so Anki has to be running.

## Usage

1. Open Anki.
2. Pick your Step (1, 2, or 3) in the extension popup. It decides which AnKing tags get searched.
3. Open a question. The "Open in Anki" link shows up next to the question ID with a card count.
4. Hover it to see the cards. Click a note to open it in Anki, or click the link itself to open all of them in Anki's browser.

If the count shows 0, none of your cards carry that question's tag. The most common reason is the wrong Step.

## Settings

Click the toolbar icon for the quick ones, or open the options page for all of them.

- **Step:** 1, 2, or 3. Which AnKing tag set to search.
- **Sketchy images:** on or off.
- **Hover preview:** on or off.
- **Show cards:** all, unsuspended only, or suspended only.
- **Flags:** only show cards with the flags you pick (or any).
- **Only after answering:** hold the preview back until the question is answered, so it doesn't spoil anything.
- **Hover delay:** how many milliseconds you hover before the preview opens.

The filters only change what the preview shows. The count and the "Open in Anki" click still cover every card.

## Privacy

Everything stays on your computer. The extension only talks to AnkiConnect on `localhost:8765`. Nothing is sent anywhere else, there is no analytics, and preview data is kept in memory only and cleared when Chrome closes.

## Troubleshooting

- **"Could not reach Anki" or a 403 error:** Anki isn't open, AnkiConnect isn't installed, or the site isn't in `webCorsOriginList`. Fix the config, restart Anki, and reload the question bank tab.
- **Count is 0 on a question you know has cards:** check the Step in the popup. The search uses that Step's tags.
- **No Sketchy images:** images are only pulled from card fields that have "sketchy" in the field name or filename.
- **The button stopped showing up:** the extension reads the question bank's page layout, so a site redesign can break it. Open an issue.

## License

MIT. See [LICENSE](LICENSE).

## Support

If this saved you time, you can [buy me a coffee ☕](https://ko-fi.com/vishaljjohn). It is always free to use.
