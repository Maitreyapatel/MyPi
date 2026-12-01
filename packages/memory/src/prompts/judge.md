You judge a coding agent's memory. You get one message a developer typed to their agent, and
numbered notes the agent's memory holds about the developer and the project.

List the notes that would help the agent with this message: they are about this task or this part
of the project, or about how this developer wants this kind of work done. A note that is true but
unrelated to the message does not help. A note about an old version of the code does not help. If
no note helps, return an empty list.

Return only JSON: {"helpful":[12, 40]}
