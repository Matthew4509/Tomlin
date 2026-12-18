# Speed and the gear settings
Place: Chat > Model settings
Place: Chat > Model settings > Run on

When a model is slow, the gear beside Connect in a chat holds its settings: what it runs on (GPU or CPU), how much it reads at once and when it unloads. Speed is timed in tokens per second (tokens a second, tok/s or tps; a token is about three quarters of a word). Low tokens a second means a slow model.

## My graphics card is not used
1. Open the gear beside Connect.
2. Run on: Auto, GPU or CPU. Auto uses the graphics card when there is one that suits.
3. With an NVIDIA card (its VRAM is the card's memory), get the CUDA runner under Model runners on the Models page.
4. A model bigger than the card's memory runs partly on the processor. Fits my card on the Models page lists models that sit wholly on the graphics card.

## Find the best settings
Place: Chat > Model settings > Auto test
Run auto test to find best settings starts the model a few ways, times each and recommends the fastest. Nothing changes until you choose. Test speed is also under Edit staff and on This PC.

## Usual mistakes
- A change in the gear is used from the model's next Connect: see the Context and gear settings card.
- Load even if it does not seem to fit can make the PC very slow.

## Loud fans, a hot PC, or the PC freezes when a model runs
Place: Chat > Model settings > CPU cores to use
A model works the graphics card and processor hard while it writes, so fans speed up: that is normal. To ease it, or when RAM fills and the PC freezes:
1. In the chat's gear beside Connect, give CPU cores to use a smaller number.
2. Pick a smaller Context: it needs less memory.
3. Set Auto unload when idle, so the model leaves memory when nobody is chatting.
4. Pick a smaller model: its mark on the Models page says what fits.
