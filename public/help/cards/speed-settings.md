# Context and the gear settings
Place: Chat > Model settings > Context
Place: Chat > Model settings > Memory for the context

The gear beside Connect in a chat holds the model's settings. Two of them are often mixed up: Context, and Memory for the context.

## The settings
- Context is the context size: how much it reads at once. Bigger reads more but needs more memory. 8k (the default) suits a chat; 32k or more suits long files and code, when the memory allows.
- Memory for the context (Full size, Half or Quarter) is not the context size: it is how that room is stored. Half saves memory with almost no loss.
- Auto unload when idle: Never (the default), or 5 minutes to 8 hours.
Place: Chat > Model settings > Auto unload when idle
- Lazy mode: Auto turns it off when the PC has the RAM for the whole file. With it on, an answer can wait for the drive.
Place: Chat > Model settings > Lazy mode
- CPU cores to use (threads), Load early, and Guessing model (a small model of the same family that guesses words, for speed).
- Enable live stats shows tokens a second under each answer.

## I changed a setting but nothing changed
- A change in the gear is saved at once and used from the model's next Connect. With the model loaded, Reload now beside the Saved line reloads it (it interrupts anyone using that model). Closing the chat or starting a new one changes nothing.
- Load even if it does not seem to fit can make the PC very slow.
