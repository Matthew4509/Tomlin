# Memory: the staff notebooks
Place: Settings > Memory
Place: Chat > Memory

Memory is what your staff remember between chats: a notebook (a diary of facts, if you like) for each hire, and a team notebook everyone you hire reads. Its lines are read fresh before each answer. A model never writes memory by itself.

## Add a line
- Type remember: … in a chat (remember for the team: … for the team notebook).
- Press Pin under a message.
- Press Add entry in the memory editor.

## The memory editor
Open Settings, Memory (or Memory on a person's page, or Open the memory editor in a chat's Memory window). On the left are the notebooks, in the middle the one you picked as a List or as Text, and on the right what the model gets of it on the next answer. Search looks in every notebook at once. A group called Always send is sent on every turn. Each notebook is a plain .md file in data\memory: Open file opens it in Notepad.

## Suggestions wait in the Inbox
A model may suggest a line at the end of an answer. It waits in that notebook's Inbox, and is never sent to a model, until you press Keep (or Edit then keep). Drop throws it away.

## It forgets, or does not remember
- A hire with the Default role reads no memory: give them a role.
- A suggested line is not used until it is kept from the Inbox.
- Each notebook gets at most a fifth of the model's room (its context). When it does not fit, the lines that share the most words with what you asked go first. The right side of the editor says what is sent whole, in part, or left out.
- A line that looks like a key or a password is kept but never sent.
- A notebook holds up to 200 entries or 100,000 characters.
