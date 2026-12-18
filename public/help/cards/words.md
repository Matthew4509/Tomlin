# Words: VRAM, Q4, B, gguf, tokens and others
Place: Settings > Models

General words about AI models, as TOMLIN uses them.

## B: billions of parameters
The B in a model's name (4B, 9B, 35B) is how many billions of numbers it has. More is usually smarter, bigger and slower.

## Q4, Q8, quantization
Q4, Q5, Q8 (and IQ4, UD-Q4_K_XL) say how tightly the model's numbers are squeezed: quantization. Q8 is near full quality and about 1 GB per billion; Q4 is about 0.6 GB per billion, a little less smart and much smaller. Q2 and IQ1 lose a lot.

## gguf
A .gguf file is one model in the format TOMLIN's runners read. Big ones come in parts (00001-of-00003).

## VRAM, graphics memory
VRAM is the graphics card's own memory. A model that fits in it runs fast; what does not fit runs from RAM on the processor, much slower. Allow 1 to 2 GB for the context beside the model file.

## Is my graphics card enough
General advice: a 12 GB card (an RTX 3060) holds a 14B model at Q4 fully. A 30B dense model does not fit and runs part on the processor, slowly. A mixture of experts model such as 35B-A3B (A3B: 3 billion used for each word) runs well with most of it in RAM, given 32 GB of RAM. The marks on the Models page say what fits each PC.

## Tokens and context
A token is a piece of a word, about three quarters of a word. Speed is tokens a second. The context is how many tokens the model reads at once: the chat, files and answers. More context needs more memory.

## Runner, llama.cpp
A runner is the program that loads a model and writes its answers. TOMLIN's chat runners are builds of llama.cpp, a free open-source runner: CPU, Vulkan for any graphics card, CUDA for NVIDIA.

## Dense and mixture of experts (MoE)
A dense model uses all of itself for each word. A mixture of experts uses only a part (the A in A3B), so it is quicker than its size.

## mmproj, vision add-on
An mmproj file lets a model look at pictures. It sits beside the model file.
