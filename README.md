# Command&Control

Turn-based small-unit tactics on real satellite photos. You plan, the turn plays
out, you react. Closer to chess than to a shooter.

## Run it

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5178.

## How it plays

- **The briefing** takes its time the first time on a mission: the objective, the ways in, each
  guard you paid to know about, then the alarm. Space is next, Escape skips it all, and WATCH THE
  BRIEFING AGAIN is in the panel. After that, or once you have won there, it is the short one.
- **Home** is the Earth, turning, with every mission pinned to its real place. Behind it drift
  photos of the missions and the game's own code (`src/ui/backdrop.ts`).
  The colour is the risk: green low, yellow medium, red high. It comes from test
  matches on that map, and riskier missions pay more. A filled dot is a finished
  map, a ring is one nobody has marked yet.
- Pick a mission, then a type, then your three operatives, their weapons and one kind of
  grenade each: smoke, frag or flash. Intel on the enemy is sold on the same page.
- Your three operators are always elite. Nobody levels up. The plan decides it.
- **Draw the whole plan first.** It runs until something changes, then stops and
  asks for one decision about the team.
- Nobody on your side fires until you order it or the enemy is onto you. **The
  first shot is yours**, and a guard who has not noticed rarely survives it.

### Mission types

| | You win by | You lose if |
|---|---|---|
| **Attack** | Taking the objective from its guards. On open ground no guard may be left close by, and they come back for it | Your team goes down |
| **Secure** | Holding a neutral objective alone for 25 seconds, or putting the other team down | They do it first |
| **Defend** | Still holding after three minutes, or stopping all five | They hold it for six seconds |

### Map study

Before you plan, red shows the ground the objective can shoot at, and up to three
ways in are drawn with how long each leaves you in the open. Pick one for the man
you have selected or draw your own. In Defend it shows their likely ways in, and
you place your men first. **M** brings it back.

### Planning

| | |
|---|---|
| 1 2 3 | Pick a man. Twice quickly brings the map to him |
| Click the ground | He goes there, and next to cover he gets behind it. Click again to carry on from there |
| Shift and click | That exact spot, with no pull toward cover |
| Click an enemy | Shoot him from where he is. It never moves him. With no shot, the spots that have one light up: click one to send him |
| Right click an enemy | Pin him |
| Click a number beside an enemy | That man shoots him, whoever is selected. Filled green is a clean shot, amber waits for him to come up. Right click to pin |
| The same click again | Takes the order back |
| Drag his line, or a stop | Bend the route, or move the stop |
| Drag a soldier | Start his route again |
| Q W E R | Crawl, sneak, walk, rush |
| F after a path | Walk + fire: he shoots into an area all the way along it. F again for only when he gets there |
| G after a path | Take turns along it with another man: one shoots, the other moves. G again and both go at once, each to his own cover |
| F / T / V | Cover fire / grenade / ambush, then click where |
| J | Keep moving: he does not stop to shoot on the way. Works while the clock runs, except against another player |
| G / H / B | Stay with a mate, one shooting while the other moves / wait for the next GO / hold fire |
| Backspace / Z | Remove the last order / undo |

Each man has one route. Every pace keeps out of sight as far as it can, RUSH by a
shorter way, and the line says how many seconds he can be seen for. The box under
your team shows the chosen man's plan step by step. After a stop, the first new
order replaces what is left of his plan, and later ones add to it.

The ring round a man shows which sides are covered: blue for a car or low wall,
green for leaves, orange for a building. The percentage is how much of the nearest
enemy's fire that place stops. A red arrow is an enemy with a clear shot at him.

A sniper rifle cannot pin or walk and fire. A machine gun is far the best at both.

Grenades go 28 metres at most, and the ring shows it. In an ambush a man fires
without being told at whoever walks into the area.

Lines run from the chosen man to every enemy in sight: solid green is a clean
shot, dashed amber means the enemy is in cover, and a line that stops short ends
at whatever is in the way.

Men who have each been given somebody to shoot wait for one another and fire
together, for up to 20 seconds. If the team is noticed first, they fire at will.

Once the fight is on, a man on the move stops for up to four seconds to shoot an
enemy in the open within 32 metres, then carries on. A man told to shoot somebody
behind cover takes anyone who walks into the open first, then goes back to him.

### Going over things

A clicked route goes round, unless over is the only way. Drag his line onto a
fence, a car or a low wall and he climbs it there. A yellow warning sign marks the
spot with how long he is exposed. He cannot shoot and has no cover until he is
down. Fences need a walk or a rush, cars and low walls a rush.

### Grenades

| | Does | Watch out |
|---|---|---|
| **Smoke** | Hides whoever crosses behind it | Stops no bullets |
| **Frag** | Kills or wounds up to 6 metres in the open, 7.5 in a room. Men who see it land run | Your own men too |
| **Flash** | Stuns a room for 5 seconds, 3 in the open | Hurts nobody. Stay out until it goes off |

Into a building it has to go through a window or a door, from 16 metres or less,
or up the stairs. **X** picks the floor. The enemy does not throw any yet.

### Surprises

The clock stops when an enemy is spotted, the team is seen, a man is hit or
pinned, an enemy goes down, or everybody is in position. The team answers appear
above GO on **A S D**. Rest on one to see who would do what, then GO. Orders to one
man at a time work here as well.

| Key | |
|---|---|
| Space or Enter | GO, or pause |
| Tab | Ask about the next enemy |
| K / P | Kill or pin the enemy being asked about |
| X | Look at the next floor up |
| C / N / M | Cover shading / terrain / study the ground |
| 0 / Esc | Fit the view / cancel |

### Arrivals and people

In open country the team comes by helicopter, in a town by vehicle, through a door
or on foot. Towns have a few civilians until the first shot. Walking near them, a
man is noticed 10 to 20 percent closer than he would be alone. Nobody can hit them.

## High ground

Every map carries the real height of the ground. Thin lines on the map join places of
the same height, and the number is metres above the lowest point.

- A rise between two men blocks sight and bullets, like a wall.
- From above, a man sees over cars and low walls, so cover protects less against him.
- Uphill is slower, and routes know it.
- Heights are true to about 10 to 30 metres on the ground: hills and terraces, not ditches.
  In towns only the overall slope is used, because the survey also saw the roofs.
  A place that rises less than 8 metres is played flat.

## The rules of the ground

Nothing on a map is invented. You mark a map by looking at the photo. Until then it has
what is really mapped there, and the trees that can be seen in the photo.

| | Walk through | See and shoot past | Protects you |
|---|---|---|---|
| **Structure**: building, high wall | No | No | Yes |
| **Cover**: car, low wall, crate | No | Yes, over it | Only when kneeling right behind it |
| **Greenery**: hedge, tree, bushes | Trees and bushes only | Partly | Hides you, stops nothing |

A shot aimed at a man through something in between hits far less: about 1 in 100
through cover, 1 in 10 through greenery, never through a structure except by a
window or door. Fire like that still keeps his head down.

Maps nobody has marked have no cars, because nobody has mapped those. Under thick jungle
only the treetops can be seen, so nothing below them is claimed.

## Classes

The operatives page comes up before every mission. Each man has a class and one of
three weapons for it. Any mix of three is allowed.

| | Good at | Bad at |
|---|---|---|
| **Recon sniper** | One shot, one man. Sees furthest. Best from a perch | Slow to fire, poor up close. After his first shot they stay out of his sight, so he has to move |
| **Heavy** | Machine gun pins fast, armour takes hits | Slow and loud |
| **Light** | Fast, quiet, carries the most grenades. Best at going in | Weak past 60 metres |

## Buildings

- A building with a **door** can be entered. Windows are cut on every floor, and
  stairs join all the floors.
- The floor buttons on the map (or **X**) choose which floor your clicks mean.
  Click a window to send a man to it.
- Upstairs at a window is a **perch**, marked on the map as `▲2F PERCH`. He sees
  over walls and hedges, and men behind cars are less hidden from him.
- A man at a window covers about 60 degrees either side, and can be shot from the
  same angles.
- **STORM IN** marks the spot inside his own building where his window does not
  protect him.
- An attack is won when one of yours has been inside for six seconds with no enemy in there.

## Winning a fight

From the front, cover nearly always saves a man. **Pin him** with one operator
and he keeps his head down and cannot shoot. **Get round the side** with another
and he is exposed.

Left alone, your men fight from their cover: up, a few rounds, down again, and a
step or two along the same cover for a better line. They never leave it unless you
say so or they are hit in the open. A man with no shot says so and waits for you.

## Getting paid

You start with $250,000. Winning pays $300,000, $450,000 or $600,000 by risk, up to
$150,000 for being quick and $50,000 for each man who comes home. A map pays its
best result once: beating it pays the difference. Losing pays nothing. The money is
kept in this browser.

### The shop

SHOP is at the top right of the home screen. Gear is yours for good, supplies are used up.

| | Price |
|---|---|
| Weapons: automatic rifle, battle rifle, shotgun, suppressed bolt-action, marksman rifle | $240,000 to $680,000 |
| Gear: long scope, suppressor, heavy plates, big magazines, grenade pouch. Two a man at most | $180,000 to $460,000 |
| Drone parts: battery, quiet rotors, camera | $300,000 to $750,000 |
| Grenades after each man's first in a mission: smoke / flash / frag | $10,000 / $15,000 / $20,000 |

Every piece costs a man something as well, so nothing is simply better. 1 v 1 uses no
bought gear.

### Flying the drone

FLY THE DRONE on the team page, $40,000 a flight, before the mission.

- **W A S D** flies, and the battery lasts 50 seconds.
- High up, the camera finds men. Go lower to see what they carry and where they walk.
- Too low for too long and they hear it. They are then on their guard when you land.
- Whoever you found is on your map until you win there, and the suggested ways in keep
  clear of them.

### Intel

The ground, the doors and the ways in are free. The enemy is not:

| | Price | |
|---|---|---|
| Head count | $60,000 | How many, and what they carry |
| Reinforcements | $90,000 | Who else is near and the way they come. Free if there is nobody |

It is shown on the way in and on the map, and it is always true. It stays yours
until you win that mission. Secure sells only the head count, 1 v 1 none.

## 1 v 1

Open the game in two windows on the same computer and choose **1 V 1** in both.
The first window is ALPHA and picks the map. Both plan at once, neither sees the
other's orders, and both plans play out together. ALPHA attacks, then BRAVO. If it
is level, a neutral objective decides it. Ratings start at 1000. There are 90
seconds to plan each time the clock stops. **PRACTISE AGAINST THE COMPUTER** does
not change your rating.

## Making a map

Type a place under **GO ANYWHERE**, frame the ground you want, then mark it up.
For a place on the list, choose it and press **MARK UP MAP**.

- **Boxes at any angle:** drag along one side, move out, click. Or click the
  corners one at a time for any shape.
- **Reshape:** pick a shape, then drag a corner, drag a small dot to add a corner,
  or double-click a corner to remove it. Drag the ring (or Q / E) to rotate.
- **Buildings:** click a wall with DOOR or WINDOW, click inside with STAIRS. Set
  the floors, or make it the objective, in the card at the top right.
- If the outlines sit off from the photo, pick nothing and slide them all with the
  arrow keys.

Saving writes `public/maps/<place>.json`, which ships with the game. Going back to
the home screen saves too.

Saving needs the dev server. A published build can play maps but not save them.

- **Fences** are their own type at the end of the list: they stop feet, and nothing else.

### Drawing the enemy

Under THE ENEMY in the map editor. The plan is saved with the map
(`setup.enemy`), and the player never sees it. 1 v 1 ignores it.

- **Guard** (G): click to post him, drag to aim him. Click him for his weapon,
  floor, patrol, and what he does once he knows where you are: hold, fall back,
  come round the side, or push up. START FROM THE GAME'S GUARDS copies the ones
  the game would have placed.
- **Base** (B): one to five men and the way they come. Reinforcements in an
  attack, the attackers in Defend, and where the other team starts in Secure.
- **Your ideas**: free text, saved with the map. The game does not read it.

## Where things are

| | |
|---|---|
| `src/missions.json` | The places, their coordinates and photo sharpness |
| `src/ui/` | Globe, home screen, map editor, flyover, mission results and money |
| `src/map/` | Photos, mapped buildings, marked maps |
| `src/risk.json` | Measured risk for each map. A changed map is estimated until measured again |
| `src/engine/` | The simulation. No drawing, seeded, so a turn can be replayed for 1v1 |
| `src/render/` | Drawing the mission |
| `src/engine/recon.ts`, `src/ui/recon.ts` | The drone |
| `src/engine/gear.ts`, `src/ui/shop.ts` | What gear does, and the shop |
| `public/terrain/` | What is mapped at each place, plus the trees read off the photo |
| `public/maps/heights-*.json` | Heights, saved the first time a place is loaded |
| `scripts/bake-terrain.mjs` | Fetches building outlines for new places |

## Not built yet

1v1 over the internet, enemy forces by region, a support soldier, timed reinforcements,
enemy grenades, air support, sound.

Imagery © Esri, Maxar, Earthstar Geographics. Buildings © OpenStreetMap contributors,
new places by way of OpenFreeMap. Heights: Terrain Tiles on AWS (Mapzen and others).
