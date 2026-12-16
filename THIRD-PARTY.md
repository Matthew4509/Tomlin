# Third-party parts

TOMLIN's own files are under the MIT licence with the Commons Clause (LICENSE). These parts are other people's and keep their own licences.

## Shipped in the zip

| Part | Version | Licence | Where |
|---|---|---|---|
| Node.js (node.exe, Windows x64), runs TOMLIN and its installer | 24.16.0 | MIT; it contains parts under their own licences (V8, OpenSSL, ICU, libuv, and others), listed in full in runtime/node/LICENSE (the LICENSE file of that Node.js release, https://github.com/nodejs/node/blob/v24.16.0/LICENSE) | runtime/node |
| llama.cpp (llama-server, CPU build) | b11284 | MIT | runtime/llama-cpu |
| llama.cpp (llama-server, CPU build, the newer one: reads Qwen 4) | b12977 | MIT | runtime/llama-cpu2 |
| stable-diffusion.cpp (sd-server, CPU build) | master-929 (3f8527a) | MIT | runtime/sd-cpu |
| LLVM OpenMP runtime (inside the llama.cpp build) | | Apache-2.0 with LLVM exception | runtime/llama-cpu/LICENSE-LLVM-OpenMP |
| distributed-llama (dllama worker, two CPU builds: AVX2 and AVX), only for the engine test of a linked PC | v0.17.1, built with Clang | MIT | tools/dllama (tools/dllama/LICENSE.txt) |
| sharp | 0.35.5 | Apache-2.0 | node_modules/sharp |
| libvips and the libraries inside @img/sharp-win32-x64 | 8.18.7 | LGPL-3.0-or-later (libvips; loaded as a separate DLL, not changed), others as listed in its versions.json | node_modules/@img/sharp-win32-x64 |
| ONNX Runtime (onnxruntime-node, Windows x64 only) | 1.30.0 | MIT | node_modules/onnxruntime-node |
| U2-Net small (u2netp.onnx), background remover | rembg release v0.0.0 | Apache-2.0 | models/helpers/u2netp.onnx |
| Dawn's Node bindings (npm webgpu), GPU compute for apps; Windows x64 and Linux x64 builds only | 0.6.2 | BSD-3-Clause (its LICENSE.md, "The Dawn & Tint Authors"; its package.json says MIT) | node_modules/webgpu |
| DirectX Shader Compiler (dxcompiler.dll, inside Dawn's Windows build) | as shipped in webgpu 0.6.2 | University of Illinois/NCSA (LLVM), with its notices: node_modules/webgpu/dist/win32-x64/dxcompiler-LICENSE.TXT and dxcompiler-ThirdPartyNotices.txt | node_modules/webgpu/dist/win32-x64 |
| debug and ms (needed by webgpu) | 4.4.3, 2.1.3 | MIT | node_modules/debug, node_modules/ms |
| PDF.js (pdfjs-dist), reads the text of a PDF dropped into a chat; only its Node text reader, font tables and character maps are shipped | 6.4.299 | Apache-2.0 | node_modules/pdfjs-dist |

## Downloaded when you choose them (not in the zip)

| Part | Licence | Notes |
|---|---|---|
| llama.cpp and stable-diffusion.cpp Vulkan and CUDA builds | MIT; the CUDA runtime DLLs are under NVIDIA's licence | `npm run fetch -- <id>`, ids in runtimes.json |
| Realistic Vision 6 (SD 1.5) | CreativeML OpenRAIL-M | Use limits apply (no illegal or harmful uses); commercial use allowed |
| LCM LoRA for SD 1.5 | OpenRAIL++ | |
| TAESD | MIT | |
| DreamShaper 8 LCM | CreativeML OpenRAIL-M | |
| Qwen-Image 2.1 | Qwen RESEARCH LICENSE: **non-commercial only** | Not for a business website or blog without a commercial licence from Qwen. If you share copies, the licence asks for its notice file |
| Qwen3-VL 8B (Qwen-Image's text encoder) | Apache-2.0 | |
| Chat models | Each model's own | Shown when you add them; TOMLIN does not ship any |

## Copied from your own PC after you agree (not in the zip)

| Part | Licence | Notes |
|---|---|---|
| d3dcompiler_47.dll (Microsoft's shader compiler, for GPU compute on Windows) | Microsoft's file; Microsoft's terms apply to it | Not shipped with TOMLIN. When you turn on Run GPU compute for apps on a Windows PC and press Agree, TOMLIN copies the one in that PC's own Windows folder (C:\Windows\System32) beside Dawn (node_modules/webgpu/dist/win32-x64). Nothing is downloaded. Dawn's own compiler (dxcompiler.dll) does the work unless it falls back to this one |
