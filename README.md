This allows you to see an actual graph of your vector db. It also provides some helpful diagnostics for common problems.
It still needs a lot of work and love. Yanky, slow. But its better than anything i've seen for debugging vector dbs (I saw nothing).
To connect to a production db under a VPS you need a tunnel to localhost. In **theory** it works with any db, but I just tested in Chroma.

<img width="3809" height="1900" alt="Screenshot_2" src="https://github.com/user-attachments/assets/fa271a4c-5690-4b5c-955f-559a7fb8cdc6" />

You can "ask" for queries in order to see matching vectors and their metadata, and it has different projections.
I suck at rust so I have no idea if the code is good. I just wanted to make something that I could use and maybe it comes in handy to you aswell.
