# Costs, tokens and power
Place: Left panel > My PC

How much your AI work costs in electricity, how many tokens a PC has processed, and what the same work would cost through a paid API.

## See a PC's tokens and cost
1. Press a PC in the left panel: My PC, or a linked PC.
2. Its window shows TOMLIN's version, Tokens processed, Time worked (with how many answers) and Est. power cost.
3. Open Power costs & settings below it.

## Uptime
There is no uptime in the PC window now: it does not show how long the PC or TOMLIN has been on. Time worked is only the time its models spent answering, since the date shown under Tokens processed.

## Set the power price
1. Under Power costs & settings, type Power draw while a model works (watts), for example 120.
2. Type Power price (US$ per kWh), for example 0.30.
3. Press Save power.
Power = watts × working hours ÷ 1,000 × price per kWh. Only working time counts, never the PC sitting idle.

## Cost per project, and the API price
Estimated cost per project lists each project's tokens (read, from the cache, and written), working time and power cost, beside the same tokens at the Claude Opus 5.5 API's and the ChatGPT API's list prices, with the least marked. Price per million tokens says what this PC costs per million. The API prices were checked on the date shown: Change them edits them.

## Usual mistakes
- Est. power cost shows a dash until the watts and price are set.
- Pictures are not counted in the tokens.
- A linked PC on an older TOMLIN keeps no log of its own: update it (2.0.40 or later) and it counts from then on.
- Tokens read from the cache cost no power, but an API still bills them at its lower cached price.
