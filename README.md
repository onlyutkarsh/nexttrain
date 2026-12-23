# Next Train: Live Rail Departures

Check live departures in VS Code for National Rail in Great Britain and
BART and Caltrain in the San Francisco Bay Area.

## Introduction

- **Status bar:** See your next train, platform, delays and cancellations while you code.
- **Departure board:** Click the status bar to compare departures or check which trains have already left.
- **Stops and times:** A scrolling ticker lists the next train’s stops. Select a train to see the expected time at each stop.
- **Recent routes:** Use **Find Trains** to switch stations or return to a previous route.

![London Paddington departures with a scrolling ticker, later trains, a search for Reading, swapped stations, recent routes and a click on the Heathrow train revealing its stops and times](marketplace/paddington.gif)

To get started, click **Set train route** in the status bar. Type at least
three characters to search for a station. Choose **Anywhere** as your
destination to see all departures.

## Read the status bar

The status bar shows the next departure, destination and platform when available.
Here’s how the same 17:42 train looks in four different situations.

![The 17:42 to Reading shown on time in green, delayed until 17:51 in orange, cancelled with the next train at 17:57 in red, and scheduled without a live estimate in the default text color.](marketplace/status-bar.png)

For delayed trains, the time in parentheses is the latest departure estimate.
Light themes use darker shades for readability.

## Use the departure board

The board shows local time for the selected network (UK or Pacific) and
refreshes every minute while VS Code has focus.

### Check platforms at Edinburgh Waverley (National Rail)

Read across each row for the departure time, destination, platform and status.
In this example, the 14:00 to London Kings Cross leaves from platform 6.

![Edinburgh Waverley departures for Glasgow, Dundee, London and other destinations](marketplace/edinburgh.png)

### Check delays at Embarcadero (BART)

The scheduled time is on the left. An orange **Exp** time on the right shows
when the train is expected to leave. Bay Area platforms come from the timetable
and don’t reflect live changes.

![BART departures from Embarcadero with platform numbers and updated departure times](marketplace/embarcadero.png)

### See stops from San Francisco to San Jose (Caltrain)

Select a train to see its stops and expected times. The 06:20 to San Jose
Diridon, for example, is expected at Palo Alto at 06:58.

![Expanded San Francisco to San Jose Diridon service with expected times at each stop](marketplace/san-francisco.png)

### Look up earlier departures

**Show earlier** lists up to five reported departures from the past hour,
going back no further than midnight. **Show later** returns to upcoming trains.

## Commands

| Command | Action |
| --- | --- |
| Trains: Find Trains | Search for stations or choose a recent route. |
| Trains: Show Departures | Open the board for the current route. |
| Trains: Swap Direction | Reverse a route with a specific destination. |
| Trains: Refresh | Request fresh departures, including earlier trains when viewing history. |
| Trains: Show Logs | Open the Next Train output channel. |

## Data and privacy

Next Train sends station searches, route codes and train IDs to
[Trainiac](https://traini.ac/developers). Train positions show the last
reported event, not a live GPS location.

VS Code stores your current route and up to three previous routes. With
Settings Sync enabled, these routes can sync across devices.

- Great Britain: data © Network Rail Infrastructure Limited and Rail Delivery Group, via Trainiac.
- San Francisco Bay Area: data provided by [511.org](https://511.org/open-data) via Trainiac.

## License

Next Train is for **personal, non-commercial use**. Copies and modified versions
must credit [onlyutkarsh](https://github.com/onlyutkarsh/nexttrain) and retain
the [license](LICENSE). This license does not cover third-party rail data.

[Trainiac's terms](https://traini.ac/developers#terms-of-use) prohibit commercial
use, including internal business tools, and redistribution of API responses.

## Development

Run `npm ci`, then press **F5** to launch the Extension Development Host.
Use `npm run compile` for a development build with source maps and `npm test`
to run the tests. `npm run package` type-checks and minifies the extension
before creating the VSIX.

