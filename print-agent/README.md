# Paradigm ID Card Print Agent

Prints employee ID cards from the app on the **Entrust Sigma DSE (model PX41)**.
It runs on the Windows Server 2019 machine that has the printer installed.

```
App (HR)  ──queue card──▶  Supabase  ◀──poll every 10 s──  agent.mjs (Windows Server)
                                                             │
                                                             ▼ print-card.ps1
                                                   Entrust XPS Card Printer Driver
                                                             │
                                                             ▼
                                                     Sigma DSE (192.168.51.189)
```

The app draws the card at 300 dpi (CR-80, portrait, front and back). The agent
only prints those images, so the card always matches the preview in the app.

## One-time setup on the server

1. **Driver.** Install the *Entrust XPS Card Printer Driver* (v8.8 or newer) and
   add the printer. Print a test page from *Printing Preferences*.
   - In *Printing Preferences*, turn on **print on both sides**, set the card to
     **portrait**, and switch off any driver-side "rotate back side" option.
2. **Node.js 18 or newer:** https://nodejs.org (LTS).
3. Copy this `print-agent` folder to the server, for example `C:\ParadigmPrintAgent`.
4. **Agent token.** In the app, go to **ID Card Printing → Settings → Generate agent
   token**. Copy the token; the app shows it only once.
5. **Config.** Copy `config.example.json` to `config.json` and fill in:
   - `supabaseAnonKey` = `VITE_SUPABASE_ANON_KEY` from the app's `.env`
   - `agentToken` = the token from step 4
   - `printerName` = the exact name shown in *Devices and Printers*
6. **Test print:** `node agent.mjs --test`. It prints a simple green "PARADIGM" test card.
7. **Start at boot:** right-click **`install-autostart.bat`** and choose **Run as administrator**.
   This creates a scheduled task that runs `run-agent.bat` as SYSTEM at every boot,
   with no login needed. The task restarts the agent if it stops and logs to `agent.log`.
   To remove it, run `uninstall-autostart.bat` as administrator.
   - The agent runs as SYSTEM, so set driver options (two-sided printing, card size) in
     *Printer properties → Advanced → **Printing Defaults***, not only in your own
     Printing Preferences.
8. **Printer status:** `node agent.mjs --status` shows the printer's state, such as
   ribbon out, no cards, card jam, cover open or offline. The agent sends this state
   to the app every minute, the app shows it in red, and the HR teams get an alert
   when an error starts. A failed print also includes the reason.

The app header then shows **Printer online**.

## Calibrating the alignment

`node agent.mjs --test` prints a calibration card. It has a green frame 3 mm
from every edge, and tick marks 1 to 5 mm from each edge. If the frame is not
3 mm on every side, adjust these values in `config.json`:

- `offsetXmm`: positive moves the image right, negative moves it left
- `offsetYmm`: positive moves it down, negative moves it up
- `scalePercent`: use it when frames on opposite sides are both cut or both
  too wide, for example `97` to shrink the image

Print the test again after each change. Changes apply to every card.

## Troubleshooting

| Problem | Fix |
|---|---|
| App shows "Printer offline" | Check that the scheduled task is running and read `agent.log`. The server needs outbound HTTPS to `*.supabase.co`. |
| `Invalid print agent token` | Generate a new token in the app and update `config.json`. |
| `Printer '...' not found` | `printerName` must match *Devices and Printers* exactly. |
| Card prints on one side only | Turn on duplex in *Printing Preferences* and check that `duplex` is `true` in config. |
| Back side is upside down | Toggle the driver's "rotate back side 180°" option. |
| Job fails with ribbon or hopper errors | Fix the printer, then click **Send to printer** again for that card. |

## Using the Entrust SDK later

Printing goes through the standard Windows print path, which the Entrust XPS
driver supports, so the SDK is not needed to print. The **Entrust XPS Driver
SDK** adds exact printer status (ribbon remaining, card in hopper, error
codes) through the IBidiSpl interface. To use it, replace the
spooler-polling section of `print-card.ps1` with an SDK status call. Nothing
in the app or the database needs to change.
