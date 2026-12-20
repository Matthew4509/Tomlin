# Which models are good with tools (files, web, commands)
Place: Settings > Models > Search filters
Place: Settings > Models > List

Tools are what a model uses to read and save files, search the web and run commands. Small models are often bad at them: they forget to save, stop halfway, or say they did something they did not. Pick a model that is good with tools.

## The tool marks beside each model
Place: Settings > Models > List
Each chat model has one mark: No tools (it cannot call tools at all), Basic tools (uses one tool when asked plainly, may lose its way over several steps), Full tools (chains several steps, edits files, runs commands and says when a tool failed) or Tools not tested (it can call tools, but nobody has checked how well). Only a test or a published score gives Basic or Full.

## Find a model good with tools
Place: Settings > Models > Search filters
1. Open Settings, Models.
2. In Search filters, set Tools to Full (or Basic or better).
3. The list shows only those models. Fits my card keeps it to what this PC can run.
When hiring, Hire staff has the same Tools filter beside Choose a model.

## Test a model's tools
Place: Settings > Models > List
Under a chat model on this PC, press Test its tools. Eight short tasks (made-up files, a web page, a command, a screen) mark it Basic tools, Full tools or No tools. A ninth, handed over as to a helper, marks it Good helper or Not a helper, with how often its calls broke. Nothing is changed. It takes a few minutes.

## My model is bad at tools
1. Look at its mark. No tools or Tools not tested: run Test its tools, or pick a Full tools model.
2. A Q2 or IQ1 file of a model can fail where its Q4 passes: the mark is per file.
3. Check the chat may use the tool: Web and Folder in its Options, and Chat permissions.
4. Long work stopping halfway can be a full context: pick a bigger Context in the chat's gear.
