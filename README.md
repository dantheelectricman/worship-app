# PTL (Praise the Lord)

Worship song lyrics with no ads and no accounts. A plain website on Vercel, with a Neon database for today's session, suggestions, and songs added from the admin page.

## Set up
1. **Vercel:** Add New > Project, import this repo. Under Environment Variables add `ADMIN_PASSWORD` (at least 10 characters, not used anywhere else). Deploy.
2. **Neon:** in the Vercel project, open Storage, create a Neon database on the Free plan, and connect it to this project.
3. **Redeploy** (Deployments > the latest one > Redeploy) so the app picks up the database. It creates its own tables.

Changing `ADMIN_PASSWORD` and redeploying signs out every admin device.

## Songs come from two places
- `songs.txt`: change it, push, and the app updates itself.
- The app's admin page (`/#/admin`). These are stored in Neon.

If a song is in both, the admin page's version is the one shown. A song's id is made from its title, so renaming a song in `songs.txt` makes it a new song.

Format, the same in both places:

    # Song title
    Author: Name
    Language: English

    Verse 1
    First line
    Second line

    Chorus
    First line

Write the chorus once, after verse 1. The app repeats it after every verse. The admin page also reads songbook style: `1.` verses, `R:` for the chorus, `/: ... :/` for repeats, and a row of dashes between songs. With no `#` titles, each song is named after its first line.

Only add lyrics that are public domain or that you have permission to publish.
