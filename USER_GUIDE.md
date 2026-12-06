# L.U.N.A. User Guide (CMF Phone 2 Pro)

## Navigation Tabs & Workflow Hub
- **Home**: Displays your time-aware greeting, **Holographic LUNA Core**, standby badge, daily/weekly progress, morning briefing / evening review cards, proactive focus suggestions, prioritized tasks, upcoming deadlines, and active workflow summary.
- **L.U.N.A.**: Voice-first and text conversation workspace with live streaming replies, Fish Audio custom voice playback (plus offline Android TTS fallback), language mode selector (`Auto`, `English`, `Tamil`, `Tanglish`), tool execution badges, approval confirmations, **Share / Copy**, and **Confirm Clear Conversation**.
- **Tasks**: Local SQLite task management with smart priority ranking, deadlines, subtasks, recurrence, snoozes, and quick link to **Workflows**.
- **Workflows Hub (`/workflows`)**: Accessible from Home and Tasks for reviewing pending approvals, launching multi-step templates, inspecting step execution history, and scheduling recurring routines.
- **Memory**: Browse, add, edit, pin, search, and delete long-term memories across categories (`Preferences`, `Goals`, `Habits`, `Important Information`, `Conversation Memories`) with offline sync and deletion tombstones.
- **Settings**: Notification & quiet-hours rules, Voice style/speed, Proactive cadence, Memory privacy controls, **Background Intelligence & Hands-Free Mode**, and **System Diagnostics & Health**.

## Hands-Free `"Hey LUNA"` & Diagnostics
1. Open **Settings → Background Intelligence & Hands-Free**.
2. Toggle **Enable "Hey LUNA" Wake Word** and **Background Listening** (grants `RECORD_AUDIO` + Notification permissions and shows a persistent Android notification with **Pause** and **Stop** buttons).
3. Under **Nothing OS / CMF Phone 2 Pro Battery**, tap **Battery Settings** if you wish to select **Unrestricted** so Android Doze/Sleep Standby does not suspend persistent listeners overnight.
4. Use **Stop All Background Activity** anytime to immediately halt microphone capture and cancel pending alarms/workers.
5. Open **System Diagnostics & Health** to inspect ONNX model status (`ready`), backend connectivity, pending sync count, and share sanitized diagnostics.
