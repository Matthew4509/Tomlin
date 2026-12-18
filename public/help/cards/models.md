# Models
Place: Settings > Models

A model (an AI model or LLM, a .gguf file) is the software your staff think with: a chat model writes, a picture model draws. The Models page is where you download and install them from Hugging Face.

## Download a model
Place: Settings > Models > Search
1. Open Settings, then Models.
2. Type a name or what it is for in the search box, for example qwen, gemma or coder.
3. Narrow the list with the filters on the left: size in B or GB, the kinds of model, Fits.
4. Press Download on a row. While it runs the top bar shows a downloads button: press it to see every PC's list.

## What fits this PC, and how much RAM do I need
Place: Settings > Models > Search filters
Each size has a mark: "fits this PC" (a tick), "tight on this PC" (a triangle) or "too big for this PC" (a cross). It is an estimate from this PC's RAM and graphics card memory: about the model file's size plus a tenth, plus under 1 GB, must fit in the RAM less 2 GB plus the card's memory less 1 GB. With a graphics card, "Fits my card" lists only models that sit wholly on the card. The Fits list can show a linked PC instead of this PC. Hire staff shows the memory each model needs too.

## Models you already have
Place: Settings > Models > Import models
Chat models are .gguf files. A .gguf you downloaded yourself, or files from LM Studio or another program: open Import models, then Connect, and select the folder that holds them (or move the file into the folder the Download tile shows). They are used where they are, nothing is copied or moved.

## Runners
The runners load a model and make it write or draw. The processor and Vulkan runners come with TOMLIN. The NVIDIA (CUDA) runners are under Model runners on the Models page.

## Usual mistakes
- A model marked "too big for this PC" may not load, or runs very slowly.
- Downloading a model gives it to nobody: hire someone with it in Settings, Hire staff.
