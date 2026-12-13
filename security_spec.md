# Security Specification — Kids Center Math

## 1. Data Invariants
1. **Teacher Ownership**: Every document in `/exams/{examId}` and `/examCodes/{roomCode}` is owned by a verified authenticated teacher (`teacherId == request.auth.uid` and `request.auth.token.email_verified == true`).
2. **Admin-Only PDF Textbook Storage & Review**: Only the verified Admin (`request.auth.token.email == 'kidscenter244@gmail.com' && request.auth.token.email_verified == true`) can read, list, create, update, or delete `/textbooks/{bookId}` and `/textbooks/{bookId}/lessons/{lessonId}`. Private storage paths, SHA-256 digests, and unapproved lessons are never readable by teachers or students.
3. **Approved-Only Teacher Read Gate**: Signed-in teachers can read and list `/approvedLessons/{lessonId}` strictly where `approvalStatus == 'approved'`; only the Admin can write or delete approved lesson entries.
4. **No Public Enumeration**: Neither `/exams`, `/examCodes`, `/textbooks`, `/textbooks/{bookId}/lessons`, nor `/exams/{examId}/submissions` allow unauthenticated `list` queries.
5. **Submission Integrity**: A submission in `/exams/{examId}/submissions/{submissionId}` can only be created when the parent exam exists and `isActive == true`. Scores are bounded (`0 <= score <= 30`, `maxScore == 30`, `0 <= percentage <= 100`), `answers` is bounded (`size() == 30`), and `createdAt == request.time`.
6. **Persistent Processing Checkpoints**: Queue checkpoints (`processingId`, `currentPage`, `currentSection`, `totalSections`, `completedSections`, `failedSections`, `lastCheckpoint`, `retryAfterIso`, `requestsUsed`) and status (`pending`, `uploaded`, `uploading`, `processing`, `paused_quota`, `completed`, `failed`) are strictly Admin-writable and type/size-bounded.

## 2. Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Non-Admin Textbook Write**: Regular teacher writes to `/textbooks/book1` -> DENIED (`isAdmin()`).
2. **Unverified Admin Email Spoof**: User with `email_verified: false` claiming admin email writes `/textbooks/book1` -> DENIED (`email_verified == true`).
3. **Teacher Reading Private Textbooks**: Regular teacher lists `/textbooks` to scrape `storagePath` -> DENIED (`isAdmin()`).
4. **Teacher Reading Pending/Rejected Lessons**: Teacher reads `/textbooks/book1/lessons/l1` -> DENIED (`isAdmin()`).
5. **Unapproved Lesson Injection**: Admin creates `/approvedLessons/l1` with `approvalStatus: 'pending'` -> DENIED (`data.approvalStatus == 'approved'`).
6. **Shadow Field Injection on Textbook**: Admin creates `/textbooks/book1` with extra key `publicUrl: "https://..."` -> DENIED (`keys().hasOnly(...)`).
7. **Teacher ID Spoofing on Exam**: Signed-in user A creates `/exams/ex1` with `teacherId: "userB"` -> DENIED.
8. **Orphan Room Code**: Creating `/examCodes/ABC123` without parent `/exams/{examId}` -> DENIED (`existsAfter(...)`).
9. **Cross-Teacher Exam Mutation**: Teacher B toggles `isActive` on Teacher A's exam -> DENIED.
10. **Submission to Inactive Exam**: Student submits to `/exams/closedExam/submissions/sub1` where `isActive == false` -> DENIED.
11. **Score Inflation on Submission**: Submission payload with `score: 999` -> DENIED.
12. **Client Timestamp Forgery**: Creating `/textbooks/book1` with backdated `uploadedAt` -> DENIED (`incoming().uploadedAt == request.time`).
