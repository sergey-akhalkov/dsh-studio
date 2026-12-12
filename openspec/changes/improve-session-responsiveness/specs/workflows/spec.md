# Spec Delta

## MODIFIED Requirements

### Requirement: Run authentication

An authoritative run file SHALL carry a host HMAC signature over its persisted state. The loader SHALL refuse an unsigned or modified run and MUST NOT trust its status, steps, or completion for resume, gate admission, or receipt issuance. A fabricated completed run MUST NOT authorize creation or archive and MUST NOT issue a receipt. First-step preparation SHALL reuse a verified result across processes when it can establish the same workspace, revision, and signing authority.

#### Scenario: Fabricated completed run is refused

- **WHEN** a model writes a completed intake run without a valid host signature and the gate reloads
- **THEN** the run is refused and creation or archive remains blocked

#### Scenario: Modified completed step is refused

- **WHEN** a completed step in an authenticated run is edited after signing
- **THEN** the run is refused and is not used for resume, admission, or a receipt

#### Scenario: Authenticated run resumes

- **WHEN** a validly signed interrupted run resumes
- **THEN** it continues at its pending step

#### Scenario: Another process prepares against the same revision

- **WHEN** one process has verified a large run history and another prepares a first step against the same authenticated revision
- **THEN** the second process obtains the same result without rereading and rechecking the signatures of the entire history

#### Scenario: The verified revision is stale

- **WHEN** another process changes the history after verification, or the current revision or signing authority cannot be established
- **THEN** the previous result cannot authorize admission, and only currently authenticated records can contribute to the decision

## ADDED Requirements

### Requirement: Cancellable pre-step waits

Workflows SHALL honor the owning turn’s cancellation during queue waits, shared-access waits, and expensive preparation. A stopped turn SHALL leave a wait without waiting for earlier work to finish and MUST NOT start new work when that wait clears. Required cleanup SHALL complete and surviving events SHALL retain their order within the session.

#### Scenario: Stop while queued

- **WHEN** a turn is stopped behind a blocked session event
- **THEN** its pre-step wait exits while the earlier event is still blocked, and releasing that event later starts no work for the stopped turn

#### Scenario: Stop during preparation

- **WHEN** Stop arrives during history verification, intent handling, or a wait for shared access
- **THEN** cancellation takes precedence over starting a workflow or dispatching a reviewer, acquired resources are released, and remaining session events are processed in order

### Requirement: Atomic workflow reservation under short shared access

Pre-step admission SHALL hold shared access only for the final check of cancellation, current revision, eligibility and existing coverage, and the corresponding reservation. History verification, intent preparation, and reviewer dispatch SHALL take place outside that hold.

#### Scenario: Two processes prepare the same review

- **WHEN** two processes finish preparing the same eligible review before either has reserved it
- **THEN** exactly one reservation wins and both requests resolve to the same run with one reviewer dispatch

#### Scenario: Slow preparation does not hold admission

- **WHEN** one session is still reading history and another has finished preparing an independent eligible review
- **THEN** the ready session can check and reserve its review while the first session is still reading
