# Which model should I pick, and what can my PC run
Place: Settings > Models
Which model should I use, which is best for me, what do you recommend: Help, Which model to pick has the full table with measured speeds. In short, by the PC:
1. A low-end PC or laptop: Qwen 3.5 0.8B (0.5 GB) is fastest; Gemma 2 2B or Qwen 3.5 2B give better answers.
2. 16 GB of RAM: Qwen 3.5 9B (about 5.5 GB) is clearly smarter, and slow without a graphics card.
3. 32 GB of RAM: Qwen 3.5 35B-A3B (22 GB) gives the best answers and needs about 24 GB of free RAM.
4. For web and file work on a modest PC: Qwen 3.5 9B, or Qwen 3.5 4B (2.6 GB) as the smallest that copes.
5. Without a graphics card, avoid 12B "dense" models such as Mistral Nemo 12B: a CPU crawls on them.
6. With a 12 GB graphics card (an RTX 3060): a 9B or 14B model at Q4 runs fully on the card; a 35B-A3B runs well with 32 GB of RAM; a 30B dense model is slow.
7. For coding, pick the biggest coding or Qwen model that fits; hire it as a Coder.
The marks beside each size (below) say what fits this PC.

## A model is too big for my PC (I want a 35B)
Place: Settings > Models > Search filters
A model needs its file size plus its context, from RAM and the graphics card's memory together. When the Models page marks it Not enough memory or too big:
1. A smaller Q of the same model: Q4 or Q3 instead of Q8. Avoid Q2 and IQ1: they lose a lot.
2. A smaller Context in the chat's gear: it needs less memory.
3. A mixture of experts model (an A3B, such as 35B-A3B) writes fast with most of it in RAM: it suits a PC with plenty of RAM and a modest card.
4. Fits my card in Search filters lists only what fits; Max mode can spread a big model over linked PCs.
