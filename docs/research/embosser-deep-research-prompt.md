# Deep Research Prompt: Embosser Communication Strategies

Copy everything below the line into the deep research agent. Fill in the bracketed list of embossers your schools own before you send it.

---

## Role and goal

You are a technical researcher. Check the strategies a web-based braille editor uses to send jobs to braille embossers from several brands against the manufacturers' own technical documentation and other reliable sources. Find out:

1. Whether the bytes we send to each embosser brand are **correct, complete and safe**.
2. Whether our ways of delivering those bytes (WebUSB, raw printing through the operating system, network sharing) **will work** with each brand's hardware.
3. Whether we need to **download a manufacturer's driver or software** to learn more, and if so, exactly what to look at and how to do it legally.

Work only from documents you can cite. Clearly separate what a source **confirms** from what you **infer**.

## Embossers we most need to support

[List the models your schools actually own, for example: ViewPlus Max, Index Everest-D V5, APH PageBlaster ...]

Also cover the other models our driver list claims to support (below), and any common school embossers we're missing.

## How our software works today

The editor runs in the browser. It translates text to braille with liblouis, then a brand "driver" written in TypeScript turns the braille into raw bytes. Those bytes go to the embosser **unchanged**. The operating system's print driver never reformats them.

### Drivers (exact bytes we send)

`ESC` = 0x1B. "Generic body" means the format in item 1.

1. **Generic Text (also the fallback)**
   - Converts Unicode braille to North American braille ASCII and replaces `|` with `\`.
   - Ends every line with CR LF.
   - Puts a form feed (0x0C) between pages and one at the end.
   - If the text has no page breaks, adds a form feed every 25 lines.
   - Sends no setup commands.

2. **Index Braille (Basic-D / Everest)**, also used for **APH PageBlaster**
   - Header: `ESC DBT0,LS50,TD0,PN0,MC{copies},DP2,BI0,CH49,TM0,LP25;`
   - Then the generic body, then 0x1A (Ctrl+Z) to end the job.
   - Double-sided (DP2) is always on, 49 cells per line, 25 lines per page.
   - The model version (V3, V4, V5) is never checked.

3. **Braillo (200 / 270)**
   - Header: `ESC S1 ESC J0 ESC N0 ESC R0 ESC A22 ESC B40 ESC C1 ESC H0`
   - That is: sheet length 22 half-inches (11"), 40 cells per line, double-sided on, Z-fold off.
   - Then the generic body. No end-of-job code.

4. **Enabling Technologies (Romeo / Juliet)**, also used for **APH PixBlaster**
   - Header bytes: `ESC A @ @` (braille table), `ESC K @` (6-dot), `ESC W @` (line wrap), `ESC i @` (double-sided; `A` means single-sided), `ESC s @` (cell type NLS), `ESC L A` (left margin 1), `ESC R l` (44 cells, sent as 64+value), `ESC T K` (11" page), `ESC Q Y` (25 lines).
   - Then the braille text with only `|` replaced by `\`.
   - **No** Unicode-to-ASCII conversion, **no** line-ending cleanup and **no** final form feed. The number of copies is ignored.

5. **ViewPlus (Rogue / Max / Premier; EmBraille)**
   - The generic body, with N blank cells added to the start of every line (or N cells trimmed off). The default is 16 for Rogue/Max/Premier and 0 for EmBraille, adjustable from −80 to +80.
   - This fixes single sheets embossing too far left, seen on the Max.
   - Sends no ViewPlus setup commands. We assume the embosser accepts plain braille ASCII text.

### Ways of delivering the bytes

- **WebUSB (Chromebooks):** The browser opens the USB device directly. It prefers ViewPlus (vendor ID 0x12F2), then any device that reports the USB printer class, then the first device found. It claims the first bulk OUT endpoint it finds and writes the bytes. ChromeOS tends to take over USB printers, so we keep the device open after the first success.
- **Graham Bridge (Windows/macOS/Linux):** A small local app. On Windows it writes to the print queue with the `RAW` datatype (OpenPrinter / StartDocPrinter / WritePrinter). On macOS/Linux it runs `lp -d <printer> -o raw`. The embosser must already be installed as a printer in the operating system.
- **Shared Bridge:** One Bridge hosts the embosser on the school network and others relay jobs to it.
- **Inbox folder:** The Bridge prints any `.brf` file dropped into a watched folder, laid out at 32 cells by 25 lines by default.

### Known concerns to check

- Paper sizes and cells/lines per page are fixed in the code, not chosen by the user.
- Double-sided is always on for Index and Braillo.
- The Enabling Technologies driver skips the text cleanup the others use.
- We don't know whether ViewPlus embossers really accept raw braille ASCII on all models and connections, or only through their own graphics driver (Tiger software).
- It's unclear whether a form feed in a double-sided job moves to the next *side* or the next *sheet*, for each brand.

## Research questions

Answer these for **each brand**: ViewPlus, Index Braille (V3/V4/V5 separately), Braillo, Enabling Technologies, and APH PageBlaster and PixBlaster (find out who actually makes each and which command set it uses).

1. **Command language.** Find the official programming or "communication protocol" manual. Check every parameter in our header, one by one. Is it valid, and is the value right for US Letter / 11×11.5" tractor paper? Are any commands deprecated, model-specific or missing (for example, a required end-of-job or reset command)?
2. **Text format.** What character set or braille table does the embosser expect by default? Does it accept North American braille ASCII as is? What line ending (CR, LF, CR LF) and page break does it want? How does it treat form feeds in double-sided mode? What happens to lines longer than the cell width?
3. **Settings on the machine vs. in the job.** Which settings are stored on the embosser (front panel or setup utility) and which can a job change? Can a job header change a setting permanently? (That's a risk on shared classroom machines.)
4. **Connection.** Does the model show up as a standard USB printer class device (class 7) with a bulk OUT endpoint? What are its USB vendor and product IDs? Does it need a vendor driver just to accept raw bytes over USB, network (port 9100, LPD, IPP) or Bluetooth? Are there known problems with ChromeOS, WebUSB or CUPS "raw" queues?
5. **Graphics and tactile images.** Can graphics be sent without the vendor's software? This matters most for ViewPlus, and for Index and Braillo graphics modes.
6. **Missing models.** Which common school embossers aren't covered, and which existing drivers could support them? Examples: Index V5 family, FanFold-D, BrailleBox; Braillo 300/400/600 SF; ET Juliet 120, Romeo 60, Trident, Phoenix; ViewPlus Columbia, Delta, SpotDot.

## Reference sources to search

In rough priority order:

1. **Manufacturer documents:** user manuals, programming/protocol manuals, firmware release notes, support pages and knowledge bases. Sources: Index Braille, Braillo, ViewPlus, American Printing House for the Blind (APH), and Enabling Technologies or whoever now distributes its products.
2. **Open-source software that already drives these embossers.** Compare their byte sequences with ours and note any differences:
   - APH **BrailleBlaster** (our attribute model was partly based on it)
   - DAISY **brailleutils** / **Dotify**
   - **liblouisutdml**
   - **odt2braille**
   - CUPS filters or backends for embossers
   - Any GitHub project that sends jobs to embossers
3. **Commercial braille software documents:** embosser setup guides from Duxbury DBT, the ViewPlus Tiger Software Suite and Index's own tools. They often list per-model settings and known quirks.
4. **Community and support threads:** TVI and braille transcriber forums, ChromeOS and WebUSB bug trackers. Use these only to back up or flag problems, never as the only source for a command.

## Should we download drivers or software?

For each brand, recommend one of these:

- **A. Not needed:** the public documents are enough.
- **B. Inspect, don't install:** download the driver package and inspect the files without installing them. This includes Windows INF files, CUPS PPD files, filter scripts and embedded command tables. List the exact package name and URL, and which files to read.
- **C. Install and capture:** install the vendor driver and use "Print to file" (or a CUPS/spooler capture) to save a known test page. Then compare the captured bytes with ours. Describe the test page and the capture steps.
- **D. Ask the vendor:** request the protocol documents directly. Name the contact route if one exists.

For B and C, check the license (EULA) terms. Say whether inspection or capturing output for compatibility purposes appears to be allowed. Don't recommend decompiling or getting around license protections. Flag anything that would need permission.

## What to deliver

1. **Summary verdict table:** one row per brand or model. Columns: our strategy is right / partly right / wrong; how confident you are; the top fix; the driver recommendation (A–D).
2. **Check of each parameter:** for each driver, a table of every header command, our value, the documented meaning, the correct value, and a citation (URL plus page or section).
3. **Differences from open-source software:** where BrailleBlaster, brailleutils and the others send different bytes from ours, quote both.
4. **Connection findings:** USB IDs, printer-class support, network options and known ChromeOS/WebUSB/CUPS problems, for each brand.
5. **Prioritized list of fixes:** concrete code-level changes (for example "Index V5: replace DP2 with …; add ESC … reset"), ordered by risk to student materials. A wrong page layout or a wasted ream of paper counts as high risk.
6. **Open questions:** anything you couldn't confirm, and the cheapest way to settle it (a document to request, or a test to run on real hardware).
7. **Bibliography:** every source with its URL, date or version, and whether it's official, open-source or community.

Be concise and technical. If two sources disagree, show both and say which you trust and why. Don't invent command syntax: if you can't find documentation for a command, say so.
