# My model or its answers are too slow: what to check
Place: Chat > Model settings > Auto test

Too slow, takes ages, a staff member or new hire slow to answer, tokens a second low, slow to load? Check these in order.

## 1. Run the speed finder first
Place: Chat > Model settings > Auto test
In the chat's gear beside Connect, press Run auto test to find best settings. It starts the model a few ways, times each and recommends the fastest; nothing changes until you choose. In the My PC window (left panel), each chat model also has Find the fastest setup and Tune settings (2 min).

## 2. See the speed
Place: Chat > Model settings > Live stats
Tick Enable live stats in the gear: each answer shows its tokens a second.

## 3. Your PC: graphics card, RAM and drive
Place: Left panel > My PC
1. The My PC window shows this PC's RAM and graphics memory, and each model's size.
2. A model bigger than the graphics card's memory runs partly on the processor: much slower. Fits my card on the Models page lists models that fit.
3. The drive: a model is read whole before it answers. From a hard disk (HDD) that takes minutes; from an SSD or NVMe SSD, seconds. A model on a hard disk has an HDD mark in the My PC window, its load time, and Move to SSD when an SSD here has room.
4. Model storage shows every drive's kind by its light: NVMe SSD, SSD, hard disk, or very slow hard disk (under 60 MB/s).
A slow drive slows loading, not the writing once loaded, unless RAM is short and Windows reads the model again.

## 4. Smaller or lighter
1. A smaller model, or a lower Q (Q4 instead of Q8), is faster.
2. A mixture of experts model (35B-A3B) writes faster than a dense one of its size.
3. A smaller Context is a little faster and needs less memory.
4. Think mode writes its thinking first: Quick answers sooner.

## 5. Tools and a full context
Tools are read once a chat, so rarely slow it. A long chat fills the context: start a new one.
