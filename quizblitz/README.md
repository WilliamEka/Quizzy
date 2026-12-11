# QuizBlitz — a Kahoot-style live quiz

The host puts the quiz on a big screen. Players join from their phones with a **room code** and a **nickname**, answer against the clock, and see the live scoreboard after every question.

## Run it locally

```bash
npm install
npm start            # http://localhost:3000
npm test             # optional: simulates a full game with 1 host + 3 players
```

Players on the same Wi-Fi can join at `http://<your-computer-ip>:3000`.

## Put it on the web: GitHub + Render, all in the browser

1. Unzip this folder on your computer.
2. On github.com, click **New repository**, name it `quizblitz`, and click **Create repository**.
3. On the empty repository page, click **uploading an existing file**. Drag in everything *inside* the `quizblitz` folder: `package.json`, `package-lock.json`, `server.js`, `render.yaml`, `README.md`, and the `public`, `quizzes` and `test` folders. Then click **Commit changes**.
4. On render.com, sign in with GitHub and click **New → Web Service**. Pick the `quizblitz` repository; Render reads `render.yaml` and fills in the settings for you. Click **Deploy**.
5. After a few minutes you get a link like `https://quizblitz-xxxx.onrender.com`. Anyone can open it; no account needed.

To add a quiz later, upload its `.json` file into the `quizzes` folder on GitHub. Render redeploys automatically.

## Other hosting options

It's a normal Node app (Node 18+), so it runs on any host that supports WebSockets:

- **Render.com**: New → Web Service → connect your repo. Build `npm install`, start `npm start`.
- **Railway / Fly.io / a VPS**: same idea, just run `npm start`. The `PORT` env var is respected.
- **Quick test from your laptop**: `npx localtunnel --port 3000` or `ngrok http 3000` gives you a public link.

Note: games are kept in memory. Restarting the server ends any running game. Free hosting tiers may also "sleep" when idle, so open the site a minute before you start.

## How a game runs

1. Open the site and choose **Host a game** or **Join a game**.
2. Host: pick a quiz from the library, paste JSON, or upload a `.json` file. You can also override the seconds per question. Then **Create game**.
3. Share the 6-digit code, or the join link `https://your-site/?code=123456`. Click a player's name in the lobby to remove them.
4. **Start** opens question 1. A question ends when the timer runs out, when everyone has answered, or when the host clicks **End question**.
5. The reveal screen shows the correct answer and how many players picked each option. Players see ✔/✖ and the points they earned.
6. **Scoreboard** shows the top players, the points each one just gained and how their rank moved. The host clicks **Next question**.
7. After the last question, **Final results** shows a podium and the full ranking.

Refreshing the page is fine for both host and players: they rejoin the same game automatically.

## Scoring

- Wrong answer or no answer: **0**
- Correct answer: **1000 points if answered instantly, falling linearly to 500 at the last second**:
  `points = round(1000 − 500 × timeTaken / timeLimit)`

The server times each answer, so a player's clock can't be used to cheat. Correct answers are only sent to players after the question ends.

Change `MAX_POINTS` / `MIN_POINTS` at the top of `server.js` to adjust this.

## Quiz format

Save quizzes as `.json` files in the `quizzes/` folder (they appear in the host's library), or paste/upload them when hosting.

```json
{
  "title": "Indonesian History",
  "timeLimit": 20,
  "questions": [
    {
      "question": "In what year did Indonesia proclaim independence?",
      "options": ["1942", "1945", "1949", "1950"],
      "answer": 1,
      "time": 15
    },
    {
      "question": "True or false: Borobudur is a Buddhist temple.",
      "options": ["True", "False"],
      "answer": "True"
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `title` | no | Shown to the host and players |
| `timeLimit` | no | Default seconds per question (5–600, default 20) |
| `questions[].question` | yes | Question text |
| `questions[].options` | yes | 2–6 answer options |
| `questions[].answer` | yes | 0-based index **or** the exact option text. Use an array such as `[0, 2]` if several options are correct |
| `questions[].time` | no | Seconds for this question; overrides `timeLimit` |

### Getting quizzes from an AI

Ask Claude (or any AI) something like:

> Make a QuizBlitz quiz JSON: 15 questions about **[topic / paste your source material]**, 4 options each, 20 seconds per question (10 for true/false). Use the format `{"title","timeLimit","questions":[{"question","options","answer"(0-based index),"time"}]}`. Output JSON only.

Then paste the result into the host screen, or save it into `quizzes/`.

## Project layout

```
server.js            game server (rooms, timer, scoring) — Express + Socket.IO
public/index.html    single page for both host and player
public/app.js        client UI
public/style.css     styling
quizzes/*.json       quiz library
test/simulate.js     automated full-game test
```
