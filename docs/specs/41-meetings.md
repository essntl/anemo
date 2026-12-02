# Spec 41 · Second brain: before a meeting (round 5, §5.7, first part)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026. This part adds the prep card
before a meeting. Most of §5.7 is left for the next round, listed below.

## Built

**Prepare for a meeting.** An event that starts within 30 minutes and has something to
prepare with becomes a Needs-you signal of kind `prep`. "Something" means linked documents,
linked tasks, or a project.

- It shows the event's title and "Starts in 20 min: 2 documents and 1 task linked". It opens
  the first linked document, or the event when there is none.
- It shows in Needs you on Home and in the Inbox (with Later), and in the Island when it
  comes up.
- `calendar/meetings.py` registers it as an attention provider (spec 38's interface). The
  API router imports the module.

The rest of the meeting flow already existed and is unchanged. **Add notes** on an event
(`links.service.create_meeting_notes`) makes a meeting-notes document linked to the event.

## Not in this part (still §5.7)

- **Related:** a "Related" section in the side panel of tasks, documents, events and chats.
  Items would be found by meaning (with an embedding model), by links and backlinks, and by
  shared people and tags; computed when an item is opened and cached per version; with a
  word-based fallback.
- **People:**
  - a `person` document type (how you know them, contact details, birthday, notes, gift
    ideas);
  - a People view;
  - birthdays as yearly reminders;
  - mentions that link to the person;
  - a person's page with everything linked to them.
- **Prep card contents:** the last notes with the attendees, open promises, and an optional
  short brief from the background model. These need People.
- **"Find action items":** meeting notes turned into suggested tasks to confirm.
- **The 30-minute window as a setting.**

## Tests

`tests/api/test_meetings.py`: an event soon with a linked document asks to prepare; one with
nothing linked doesn't, and neither does one later in the day.
