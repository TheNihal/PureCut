use crate::ffmpeg::{detect_ffmpeg, validate_candidate, FfmpegInfo};
use crate::images::run_image_convert_batch_sync;
use crate::join::run_join_export_sync;
use crate::metadata::MetadataController;
use crate::persistence::{
    collect_missing_sources, load_and_sanitize_queue_from, load_session_from, prune_finished_jobs,
    queue_file_path, session_file_path, write_atomic_json, QueueItemStatus, QueueJobStatus,
    QueueSnapshot, QueuedJobPayload, QueuedJobRecord, SessionPathReport, SessionSnapshot,
    CURRENT_SCHEMA_VERSION, INTERRUPTED_ERROR_MESSAGE, MAX_FINISHED_JOBS,
};
use crate::runner::{
    emit_legacy_outcome_progress, run_convert_batch_sync, JobRunnerState, SyncJobOutcome,
};
use crate::settings::load_settings;
use crate::tools::{
    run_audio_tool_export_sync, run_compress_export_sync, run_cover_tool_export_sync,
    run_gif_export_sync, run_transform_tool_export_sync, TransformParams,
};
use crate::trim::{run_portable_trim_segments_sync, TempWorkspace};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewQueueJobInput {
    pub title: String,
    pub subtitle: String,
    pub source_paths: Vec<String>,
    pub payload: QueuedJobPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueStatePayload {
    pub jobs: Vec<QueuedJobRecord>,
    pub running: bool,
    pub active_job_id: Option<String>,
    pub pause_after_current: bool,
    pub missing_session_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSessionAndQueueResult {
    pub session_report: SessionPathReport,
    pub queue: QueueStatePayload,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrainMode {
    DrainAllPending,
    DrainSingle(String),
}

#[derive(Debug, Clone, Default)]
pub struct ToolPathsSnapshot {
    pub ffmpeg_path: String,
    pub ffprobe_path: String,
    pub encoders: Vec<String>,
}

#[derive(Debug)]
pub struct QueueInner {
    pub jobs: Vec<QueuedJobRecord>,
    pub running: bool,
    pub active_job_id: Option<String>,
    pub pause_after_current: bool,
    pub shutting_down: bool,
    pub missing_session_paths: Vec<String>,
    pub loaded: bool,
    pub queue_path: Option<PathBuf>,
    pub session_path: Option<PathBuf>,
}

impl QueueInner {
    fn new(queue_path: Option<PathBuf>, session_path: Option<PathBuf>) -> Self {
        Self {
            jobs: Vec::new(),
            running: false,
            active_job_id: None,
            pause_after_current: false,
            shutting_down: false,
            missing_session_paths: Vec::new(),
            loaded: false,
            queue_path,
            session_path,
        }
    }

    fn state_payload(&self) -> QueueStatePayload {
        QueueStatePayload {
            jobs: self.jobs.clone(),
            running: self.running,
            active_job_id: self.active_job_id.clone(),
            pause_after_current: self.pause_after_current,
            missing_session_paths: self.missing_session_paths.clone(),
        }
    }

    fn persist_queue(&mut self) -> Result<(), String> {
        prune_finished_jobs(&mut self.jobs, MAX_FINISHED_JOBS);
        let Some(ref path) = self.queue_path else {
            return Ok(());
        };
        let snapshot = QueueSnapshot {
            schema_version: CURRENT_SCHEMA_VERSION,
            updated_at_ms: now_ms(),
            jobs: self.jobs.clone(),
        };
        write_atomic_json(path, &snapshot)
    }

    fn ensure_loaded(&mut self) {
        if self.loaded {
            return;
        }
        if let Some(ref path) = self.queue_path {
            if path.is_file() {
                let snapshot = load_and_sanitize_queue_from(path);
                self.jobs = snapshot.jobs;
            }
        }
        self.loaded = true;
    }
}

struct WorkerClaim {
    runner: Arc<JobRunnerState>,
    armed: bool,
}

impl WorkerClaim {
    fn acquire(
        ctrl: &QueueController,
        runner: Arc<JobRunnerState>,
        metadata: &MetadataController,
    ) -> Result<Self, String> {
        if ctrl.is_shutting_down() {
            return Err("Application is shutting down.".into());
        }
        if metadata.is_busy() {
            return Err("Metadata Cleaner is currently using FFmpeg. Wait for it to finish.".into());
        }
        if ctrl.is_running() || runner.running.swap(true, Ordering::SeqCst) {
            return Err("Another FFmpeg job is already running.".into());
        }
        Ok(Self {
            runner,
            armed: true,
        })
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for WorkerClaim {
    fn drop(&mut self) {
        if self.armed {
            self.runner.running.store(false, Ordering::SeqCst);
        }
    }
}

pub struct QueueController {
    inner: Mutex<QueueInner>,
    worker_handle: Mutex<Option<JoinHandle<()>>>,
    tool_paths: Mutex<Option<ToolPathsSnapshot>>,
    running_flag: AtomicBool,
    shutting_down: AtomicBool,
    next_id_seq: AtomicU64,
}

impl Default for QueueController {
    fn default() -> Self {
        Self::new()
    }
}

impl QueueController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(QueueInner::new(queue_file_path(), session_file_path())),
            worker_handle: Mutex::new(None),
            tool_paths: Mutex::new(None),
            running_flag: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            next_id_seq: AtomicU64::new(1),
        }
    }

    #[cfg(test)]
    pub fn with_paths_for_test(
        queue_path: Option<PathBuf>,
        session_path: Option<PathBuf>,
    ) -> Self {
        Self {
            inner: Mutex::new(QueueInner::new(queue_path, session_path)),
            worker_handle: Mutex::new(None),
            tool_paths: Mutex::new(None),
            running_flag: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            next_id_seq: AtomicU64::new(1),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running_flag.load(Ordering::SeqCst)
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    pub fn begin_shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.inner.lock() {
            guard.shutting_down = true;
        }
    }

    pub fn set_tool_paths(&self, info: Option<&FfmpegInfo>) {
        if let Ok(mut guard) = self.tool_paths.lock() {
            *guard = info.map(|f| ToolPathsSnapshot {
                ffmpeg_path: f.ffmpeg_path.clone(),
                ffprobe_path: f.ffprobe_path.clone(),
                encoders: f.encoders.clone(),
            });
        }
    }

    pub fn resolve_tool_paths(&self) -> Result<ToolPathsSnapshot, String> {
        let settings = load_settings();
        if let Ok(guard) = self.tool_paths.lock() {
            if let Some(ref cached) = *guard {
                let settings_matches = match settings.ffmpeg_path.as_deref() {
                    Some(saved) if !saved.trim().is_empty() => {
                        saved.eq_ignore_ascii_case(&cached.ffmpeg_path)
                    }
                    _ => true,
                };
                if settings_matches
                    && Path::new(&cached.ffmpeg_path).is_file()
                    && Path::new(&cached.ffprobe_path).is_file()
                {
                    return Ok(cached.clone());
                }
            }
        }

        let detected = settings
            .ffmpeg_path
            .as_deref()
            .filter(|p| !p.trim().is_empty())
            .and_then(|p| validate_candidate(Path::new(p), "Saved"))
            .or_else(|| detect_ffmpeg(false));

        match detected {
            Some(info) => {
                let snap = ToolPathsSnapshot {
                    ffmpeg_path: info.ffmpeg_path,
                    ffprobe_path: info.ffprobe_path,
                    encoders: info.encoders,
                };
                if let Ok(mut guard) = self.tool_paths.lock() {
                    *guard = Some(snap.clone());
                }
                Ok(snap)
            }
            None => Err(
                "FFmpeg is not configured or missing on disk. Set up FFmpeg before running queued jobs."
                    .into(),
            ),
        }
    }

    pub fn state_payload(&self) -> QueueStatePayload {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.ensure_loaded();
        guard.state_payload()
    }

    pub fn load_session_and_queue(&self) -> LoadSessionAndQueueResult {
        let session_path = {
            let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.session_path.clone()
        };

        let session_report = match session_path {
            Some(ref path) if path.is_file() => load_session_from(path),
            _ => SessionPathReport {
                session: None,
                missing_paths: Vec::new(),
            },
        };

        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if !guard.loaded {
            if let Some(ref qpath) = guard.queue_path {
                if qpath.is_file() {
                    let snapshot = load_and_sanitize_queue_from(qpath);
                    guard.jobs = snapshot.jobs;
                    let _ = guard.persist_queue();
                }
            }
            guard.loaded = true;
        } else {
            for job in &mut guard.jobs {
                if job.status != QueueJobStatus::Running {
                    job.missing_sources = collect_missing_sources(&job.source_paths);
                }
            }
        }
        guard.missing_session_paths = session_report.missing_paths.clone();
        let queue = guard.state_payload();

        LoadSessionAndQueueResult {
            session_report,
            queue,
        }
    }

    pub fn save_session(&self, mut session: SessionSnapshot) -> Result<(), String> {
        let session_path = {
            let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.session_path.clone()
        };
        let path = session_path
            .ok_or_else(|| "Could not determine application data folder for session.".to_string())?;
        session.schema_version = CURRENT_SCHEMA_VERSION;
        if session.saved_at_ms == 0 {
            session.saved_at_ms = now_ms();
        }
        write_atomic_json(&path, &session)
    }

    pub fn enqueue_job(
        &self,
        app: Option<&tauri::AppHandle>,
        input: NewQueueJobInput,
    ) -> Result<QueueStatePayload, String> {
        let record = self.build_record(input);
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            guard.jobs.push(record);
            guard.persist_queue()?;
            guard.state_payload()
        };
        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn run_single_job_now(
        self: &Arc<Self>,
        app: tauri::AppHandle,
        runner: Arc<JobRunnerState>,
        temp_ws: Arc<TempWorkspace>,
        metadata: &MetadataController,
        input: NewQueueJobInput,
    ) -> Result<QueueStatePayload, String> {
        let mut claim = WorkerClaim::acquire(self, runner.clone(), metadata)?;
        let tools = self.resolve_tool_paths()?;
        self.join_worker();

        let record = self.build_record(input);
        let job_id = record.id.clone();

        let initial_payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if guard.running || guard.shutting_down || self.is_shutting_down() {
                return Err(if guard.shutting_down || self.is_shutting_down() {
                    "Application is shutting down.".into()
                } else {
                    "Queue is already running.".into()
                });
            }
            guard.ensure_loaded();
            guard.jobs.push(record);
            if let Err(err) = guard.persist_queue() {
                guard.jobs.pop();
                return Err(err);
            }
            runner.cancelled.store(false, Ordering::SeqCst);
            guard.running = true;
            guard.pause_after_current = false;
            self.running_flag.store(true, Ordering::SeqCst);
            guard.state_payload()
        };

        self.launch_claimed_worker(
            &mut claim,
            app,
            runner,
            temp_ws,
            DrainMode::DrainSingle(job_id),
            tools,
            initial_payload,
        )
    }

    pub fn start_queue(
        self: &Arc<Self>,
        app: tauri::AppHandle,
        runner: Arc<JobRunnerState>,
        temp_ws: Arc<TempWorkspace>,
        metadata: &MetadataController,
    ) -> Result<QueueStatePayload, String> {
        let mut claim = WorkerClaim::acquire(self, runner.clone(), metadata)?;

        let has_pending = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            guard.jobs.iter().any(|j| j.status == QueueJobStatus::Pending)
        };

        if !has_pending {
            drop(claim);
            return Ok(self.state_payload());
        }

        let tools = self.resolve_tool_paths()?;
        self.join_worker();

        let initial_payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if guard.running || guard.shutting_down || self.is_shutting_down() {
                return Err(if guard.shutting_down || self.is_shutting_down() {
                    "Application is shutting down.".into()
                } else {
                    "Queue is already running.".into()
                });
            }
            runner.cancelled.store(false, Ordering::SeqCst);
            guard.running = true;
            guard.pause_after_current = false;
            self.running_flag.store(true, Ordering::SeqCst);
            guard.state_payload()
        };

        self.launch_claimed_worker(
            &mut claim,
            app,
            runner,
            temp_ws,
            DrainMode::DrainAllPending,
            tools,
            initial_payload,
        )
    }

    pub fn pause_after_current(
        &self,
        app: Option<&tauri::AppHandle>,
    ) -> Result<QueueStatePayload, String> {
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if guard.running {
                guard.pause_after_current = true;
            }
            guard.state_payload()
        };
        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn cancel_active_job(
        &self,
        runner: &JobRunnerState,
    ) -> Result<QueueStatePayload, String> {
        runner.cancel_and_cleanup();
        Ok(self.state_payload())
    }

    pub fn retry_job(
        &self,
        app: Option<&tauri::AppHandle>,
        id: &str,
    ) -> Result<QueueStatePayload, String> {
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            let job = guard
                .jobs
                .iter_mut()
                .find(|j| j.id == id)
                .ok_or_else(|| "Queued job not found.".to_string())?;

            if job.status == QueueJobStatus::Running {
                return Err("Cannot retry a currently running job.".into());
            }

            if job.status != QueueJobStatus::Pending {
                narrow_partial_convert_to_failed_items(job);
                job.status = QueueJobStatus::Pending;
                job.updated_at_ms = now_ms();
                job.started_at_ms = None;
                job.finished_at_ms = None;
                job.output_path = None;
                job.output_count = None;
                job.error_message = None;
                job.item_results = None;
            }
            job.missing_sources = collect_missing_sources(&job.source_paths);

            guard.persist_queue()?;
            guard.state_payload()
        };

        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn move_job(
        &self,
        app: Option<&tauri::AppHandle>,
        id: &str,
        delta: i32,
    ) -> Result<QueueStatePayload, String> {
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            let idx = guard
                .jobs
                .iter()
                .position(|j| j.id == id)
                .ok_or_else(|| "Queued job not found.".to_string())?;

            if guard.jobs[idx].status == QueueJobStatus::Pending && delta != 0 {
                let pending_indices: Vec<usize> = guard
                    .jobs
                    .iter()
                    .enumerate()
                    .filter(|(_, j)| j.status == QueueJobStatus::Pending)
                    .map(|(i, _)| i)
                    .collect();
                if let Some(pos) = pending_indices.iter().position(|&i| i == idx) {
                    let target_pos = (pos as isize + delta as isize)
                        .clamp(0, (pending_indices.len().saturating_sub(1)) as isize)
                        as usize;
                    let mut cur = pos;
                    while cur < target_pos {
                        guard
                            .jobs
                            .swap(pending_indices[cur], pending_indices[cur + 1]);
                        cur += 1;
                    }
                    while cur > target_pos {
                        guard
                            .jobs
                            .swap(pending_indices[cur], pending_indices[cur - 1]);
                        cur -= 1;
                    }
                    guard.persist_queue()?;
                }
            }
            guard.state_payload()
        };

        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn remove_job(
        &self,
        app: Option<&tauri::AppHandle>,
        id: &str,
    ) -> Result<QueueStatePayload, String> {
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            if let Some(idx) = guard.jobs.iter().position(|j| j.id == id) {
                if guard.jobs[idx].status == QueueJobStatus::Running {
                    return Err("Cannot remove a currently running job. Stop it first.".into());
                }
                guard.jobs.remove(idx);
                guard.persist_queue()?;
            }
            guard.state_payload()
        };

        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn clear_finished(
        &self,
        app: Option<&tauri::AppHandle>,
    ) -> Result<QueueStatePayload, String> {
        let payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            guard.jobs.retain(|j| !j.status.is_finished());
            guard.persist_queue()?;
            guard.state_payload()
        };

        emit_queue_updated(app, &payload);
        Ok(payload)
    }

    pub fn join_worker(&self) {
        let handle = if let Ok(mut guard) = self.worker_handle.lock() {
            guard.take()
        } else {
            None
        };
        if let Some(h) = handle {
            let _ = h.join();
        }
    }

    pub fn revert_any_running_to_pending(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut changed = false;
        let now = now_ms();
        for job in &mut guard.jobs {
            if job.status == QueueJobStatus::Running {
                reset_job_to_interrupted_pending(job, now);
                changed = true;
            }
        }
        guard.running = false;
        guard.active_job_id = None;
        guard.pause_after_current = false;
        self.running_flag.store(false, Ordering::SeqCst);
        if changed {
            let _ = guard.persist_queue();
        }
    }

    fn build_record(&self, input: NewQueueJobInput) -> QueuedJobRecord {
        let now = now_ms();
        let seq = self.next_id_seq.fetch_add(1, Ordering::Relaxed);
        let id = format!("job-{now}-{seq}");
        let missing_sources = collect_missing_sources(&input.source_paths);
        let kind = input.payload.kind();
        QueuedJobRecord {
            id,
            created_at_ms: now,
            updated_at_ms: now,
            started_at_ms: None,
            finished_at_ms: None,
            status: QueueJobStatus::Pending,
            kind,
            title: input.title,
            subtitle: input.subtitle,
            source_paths: input.source_paths,
            missing_sources,
            payload: input.payload,
            output_path: None,
            output_count: None,
            error_message: None,
            item_results: None,
        }
    }

    fn launch_claimed_worker(
        self: &Arc<Self>,
        claim: &mut WorkerClaim,
        app: tauri::AppHandle,
        runner: Arc<JobRunnerState>,
        temp_ws: Arc<TempWorkspace>,
        mode: DrainMode,
        tools: ToolPathsSnapshot,
        initial_payload: QueueStatePayload,
    ) -> Result<QueueStatePayload, String> {
        emit_queue_updated(Some(&app), &initial_payload);

        let ctrl = self.clone();
        let app_clone = app.clone();
        let runner_clone = runner.clone();
        let handle = std::thread::spawn(move || {
            struct RunnerRunningGuard {
                runner: Arc<JobRunnerState>,
                ctrl: Arc<QueueController>,
            }
            impl Drop for RunnerRunningGuard {
                fn drop(&mut self) {
                    if let Ok(mut guard) = self.ctrl.inner.lock() {
                        guard.running = false;
                        guard.active_job_id = None;
                        guard.pause_after_current = false;
                    }
                    self.ctrl.running_flag.store(false, Ordering::SeqCst);
                    self.runner.running.store(false, Ordering::SeqCst);
                }
            }
            let _guard = RunnerRunningGuard {
                runner: runner_clone.clone(),
                ctrl: ctrl.clone(),
            };

            let final_payload = ctrl.run_drain_loop_inner(
                Some(&app_clone),
                &runner_clone,
                mode,
                false,
                |job, r| {
                    let outcome =
                        execute_queued_payload(&app_clone, r, &temp_ws, &tools, &job.payload);
                    if !ctrl.is_shutting_down() {
                        emit_legacy_outcome_progress(&app_clone, &outcome);
                    }
                    outcome
                },
            );
            drop(_guard);
            emit_queue_updated(Some(&app_clone), &final_payload);
        });

        claim.disarm();
        if let Ok(mut wh) = self.worker_handle.lock() {
            *wh = Some(handle);
        }

        Ok(initial_payload)
    }

    pub fn run_drain_loop_with<F>(
        &self,
        app: Option<&tauri::AppHandle>,
        runner: &JobRunnerState,
        mode: DrainMode,
        exec_job: F,
    ) where
        F: FnMut(&QueuedJobRecord, &JobRunnerState) -> SyncJobOutcome,
    {
        let _ = self.run_drain_loop_inner(app, runner, mode, true, exec_job);
    }

    fn run_drain_loop_inner<F>(
        &self,
        app: Option<&tauri::AppHandle>,
        runner: &JobRunnerState,
        mode: DrainMode,
        emit_final: bool,
        mut exec_job: F,
    ) -> QueueStatePayload
    where
        F: FnMut(&QueuedJobRecord, &JobRunnerState) -> SyncJobOutcome,
    {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.ensure_loaded();
            guard.running = true;
            guard.pause_after_current = false;
            self.running_flag.store(true, Ordering::SeqCst);
        }

        loop {
            let next_job: Option<QueuedJobRecord> = {
                let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                if guard.shutting_down
                    || self.is_shutting_down()
                    || guard.pause_after_current
                    || runner.cancelled.load(Ordering::SeqCst)
                {
                    break;
                }

                let idx = match &mode {
                    DrainMode::DrainAllPending => guard
                        .jobs
                        .iter()
                        .position(|j| j.status == QueueJobStatus::Pending),
                    DrainMode::DrainSingle(target_id) => guard
                        .jobs
                        .iter()
                        .position(|j| j.id == *target_id && j.status == QueueJobStatus::Pending),
                };

                let Some(idx) = idx else {
                    break;
                };

                let now = now_ms();
                let missing = collect_missing_sources(&guard.jobs[idx].source_paths);
                guard.jobs[idx].missing_sources = missing.clone();

                if !is_multi_item_convert(&guard.jobs[idx].payload) && !missing.is_empty() {
                    let first_name = Path::new(&missing[0])
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&missing[0]);
                    let msg = format!("Missing source file: {first_name}");
                    guard.jobs[idx].status = QueueJobStatus::Failed;
                    guard.jobs[idx].updated_at_ms = now;
                    guard.jobs[idx].finished_at_ms = Some(now);
                    guard.jobs[idx].error_message = Some(msg.clone());
                    let _ = guard.persist_queue();
                    let payload = guard.state_payload();
                    drop(guard);
                    emit_queue_updated(app, &payload);
                    if let Some(a) = app {
                        emit_legacy_outcome_progress(
                            a,
                            &SyncJobOutcome {
                                status: QueueJobStatus::Failed,
                                output_path: None,
                                output_count: None,
                                error_message: Some(msg),
                                item_results: Vec::new(),
                            },
                        );
                    }
                    continue;
                }

                guard.jobs[idx].status = QueueJobStatus::Running;
                guard.jobs[idx].started_at_ms = Some(now);
                guard.jobs[idx].updated_at_ms = now;
                guard.jobs[idx].error_message = None;
                guard.active_job_id = Some(guard.jobs[idx].id.clone());
                let job_clone = guard.jobs[idx].clone();
                let _ = guard.persist_queue();
                let payload = guard.state_payload();
                drop(guard);
                emit_queue_updated(app, &payload);
                Some(job_clone)
            };

            let Some(job) = next_job else {
                break;
            };

            let outcome = if self.is_shutting_down() || runner.cancelled.load(Ordering::SeqCst) {
                SyncJobOutcome {
                    status: QueueJobStatus::Cancelled,
                    output_path: None,
                    output_count: None,
                    error_message: None,
                    item_results: Vec::new(),
                }
            } else {
                exec_job(&job, runner)
            };

            let should_break = {
                let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                let now = now_ms();
                let is_shutdown = guard.shutting_down || self.is_shutting_down();

                if let Some(entry) = guard.jobs.iter_mut().find(|j| j.id == job.id) {
                    if is_shutdown && outcome.status != QueueJobStatus::Completed {
                        reset_job_to_interrupted_pending(entry, now);
                    } else if outcome.status == QueueJobStatus::Cancelled {
                        entry.status = QueueJobStatus::Cancelled;
                        entry.updated_at_ms = now;
                        entry.finished_at_ms = Some(now);
                        entry.error_message = None;
                    } else {
                        entry.status = outcome.status;
                        entry.updated_at_ms = now;
                        entry.finished_at_ms = Some(now);
                        entry.output_path = outcome.output_path.clone();
                        entry.output_count = outcome.output_count;
                        entry.error_message = outcome.error_message.clone();
                        entry.item_results = if outcome.item_results.is_empty() {
                            None
                        } else {
                            Some(outcome.item_results.clone())
                        };
                    }
                }

                guard.active_job_id = None;
                let _ = guard.persist_queue();
                let payload = guard.state_payload();
                let stop_now =
                    is_shutdown || outcome.status == QueueJobStatus::Cancelled || guard.pause_after_current;
                drop(guard);
                emit_queue_updated(app, &payload);
                stop_now
            };

            if should_break {
                break;
            }
        }

        let final_payload = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            guard.running = false;
            guard.active_job_id = None;
            guard.pause_after_current = false;
            self.running_flag.store(false, Ordering::SeqCst);
            guard.state_payload()
        };
        if emit_final {
            emit_queue_updated(app, &final_payload);
        }
        final_payload
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn emit_queue_updated(app: Option<&tauri::AppHandle>, payload: &QueueStatePayload) {
    if let Some(a) = app {
        let _ = a.emit("queue-updated", payload.clone());
    }
}

fn is_multi_item_convert(payload: &QueuedJobPayload) -> bool {
    matches!(
        payload,
        QueuedJobPayload::ConvertMedia { .. } | QueuedJobPayload::ConvertImages { .. }
    )
}

fn reset_job_to_interrupted_pending(job: &mut QueuedJobRecord, now: u64) {
    job.status = QueueJobStatus::Pending;
    job.updated_at_ms = now;
    job.started_at_ms = None;
    job.finished_at_ms = None;
    job.output_path = None;
    job.output_count = None;
    job.item_results = None;
    job.error_message = Some(INTERRUPTED_ERROR_MESSAGE.to_string());
}

fn narrow_partial_convert_to_failed_items(job: &mut QueuedJobRecord) {
    let Some(results) = job.item_results.as_ref() else {
        return;
    };
    let has_completed = results
        .iter()
        .any(|r| r.status == QueueItemStatus::Completed);
    let failed_paths: HashSet<&str> = results
        .iter()
        .filter(|r| r.status == QueueItemStatus::Failed)
        .map(|r| r.input_path.as_str())
        .collect();

    if !has_completed || failed_paths.is_empty() {
        return;
    }

    match &mut job.payload {
        QueuedJobPayload::ConvertMedia { items, cover, .. } => {
            items.retain(|item| failed_paths.contains(item.input_path.as_str()));
            let mut new_sources: Vec<String> = items.iter().map(|i| i.input_path.clone()).collect();
            if let Some(cov) = cover.as_ref() {
                new_sources.push(cov.image_path.clone());
            }
            job.source_paths = new_sources;
        }
        QueuedJobPayload::ConvertImages { items, .. } => {
            items.retain(|item| failed_paths.contains(item.input_path.as_str()));
            job.source_paths = items.iter().map(|i| i.input_path.clone()).collect();
        }
        _ => {}
    }
}

fn execute_queued_payload(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    tools: &ToolPathsSnapshot,
    payload: &QueuedJobPayload,
) -> SyncJobOutcome {
    match payload {
        QueuedJobPayload::TrimSegments {
            original_path,
            segments,
            merge,
            ext,
            exact,
            output_stem,
            output_dir,
            cover,
        } => run_portable_trim_segments_sync(
            app,
            runner,
            temp_ws,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            original_path,
            segments.clone(),
            *merge,
            ext,
            *exact,
            output_stem,
            output_dir,
            cover.clone(),
        ),
        QueuedJobPayload::ConvertMedia {
            items,
            ext,
            reencode,
            cover,
        } => run_convert_batch_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            items.clone(),
            ext,
            *reencode,
            cover.clone(),
        ),
        QueuedJobPayload::ConvertImages {
            items,
            ext,
            quality,
            keep_metadata,
        } => run_image_convert_batch_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            items.clone(),
            ext,
            quality,
            *keep_metadata,
        ),
        QueuedJobPayload::Join {
            input_paths,
            ext,
            allow_reencode,
            output_stem,
            output_dir,
        } => run_join_export_sync(
            app,
            runner,
            temp_ws,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            input_paths.clone(),
            ext,
            *allow_reencode,
            output_stem,
            output_dir,
        ),
        QueuedJobPayload::Compress {
            input_path,
            preset,
            target_size_mb,
            max_height,
            allow_upscale,
            ext,
            output_stem,
            output_dir,
        } => run_compress_export_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            input_path,
            preset,
            *target_size_mb,
            *max_height,
            *allow_upscale,
            ext,
            output_stem,
            output_dir,
        ),
        QueuedJobPayload::Gif {
            input_path,
            start,
            end,
            fps,
            width,
            output_stem,
            output_dir,
        } => run_gif_export_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            input_path,
            *start,
            *end,
            *fps,
            *width,
            output_stem,
            output_dir,
        ),
        QueuedJobPayload::CoverTool {
            input_path,
            cover,
            output_stem,
            output_dir,
        } => run_cover_tool_export_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            input_path,
            cover,
            output_stem,
            output_dir,
        ),
        QueuedJobPayload::AudioTool {
            input_path,
            action,
            extract_format,
            output_stem,
            output_dir,
        } => run_audio_tool_export_sync(
            app,
            runner,
            &tools.ffmpeg_path,
            &tools.ffprobe_path,
            &tools.encoders,
            input_path,
            action,
            extract_format,
            output_stem,
            output_dir,
        ),
        QueuedJobPayload::TransformVideo {
            input_path,
            rotation,
            flip_h,
            flip_v,
            crop_x,
            crop_y,
            crop_w,
            crop_h,
            ext,
            hw_accel_mode,
            output_stem,
            output_dir,
        } => {
            let mode = if hw_accel_mode.is_empty() {
                load_settings().hw_accel_mode
            } else {
                hw_accel_mode.clone()
            };
            run_transform_tool_export_sync(
                app,
                runner,
                &tools.ffmpeg_path,
                &tools.ffprobe_path,
                &tools.encoders,
                input_path,
                TransformParams {
                    rotation: *rotation,
                    flip_h: *flip_h,
                    flip_v: *flip_v,
                    crop_x: *crop_x,
                    crop_y: *crop_y,
                    crop_w: *crop_w,
                    crop_h: *crop_h,
                },
                ext,
                &mode,
                output_stem,
                output_dir,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::{
        load_and_sanitize_queue_from, write_atomic_json, QueueItemResult, QueueItemStatus,
        QueueJobKind, QueueJobStatus, QueueSnapshot, QueuedJobPayload, QueuedJobRecord,
        CURRENT_SCHEMA_VERSION, INTERRUPTED_ERROR_MESSAGE,
    };
    use crate::runner::{ConvertJobInput, JobRunnerState, SyncJobOutcome};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::Ordering;
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_queue_{prefix}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn make_compress_job(id: &str, input_path: &str) -> NewQueueJobInput {
        NewQueueJobInput {
            title: format!("Compress {id}"),
            subtitle: "MP4".into(),
            source_paths: vec![input_path.to_string()],
            payload: QueuedJobPayload::Compress {
                input_path: input_path.to_string(),
                preset: "balanced".into(),
                target_size_mb: 25.0,
                max_height: 1080,
                allow_upscale: false,
                ext: "mp4".into(),
                output_stem: format!("{id}_out"),
                output_dir: String::new(),
            },
        }
    }

    #[test]
    fn single_job_run_target_ignores_older_pending_jobs() {
        let dir = unique_test_dir("single_target");
        let existing = dir.join("clip.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(dir.join("queue.json")),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());

        ctrl.enqueue_job(None, make_compress_job("j1", &existing_str))
            .unwrap();
        ctrl.enqueue_job(None, make_compress_job("j2", &existing_str))
            .unwrap();
        let after_third = ctrl
            .enqueue_job(None, make_compress_job("j3", &existing_str))
            .unwrap();
        let id_3 = after_third.jobs[2].id.clone();

        let mut executed_ids = Vec::new();
        ctrl.run_drain_loop_with(
            None,
            &runner,
            DrainMode::DrainSingle(id_3.clone()),
            |job, _runner| {
                executed_ids.push(job.id.clone());
                SyncJobOutcome {
                    status: QueueJobStatus::Completed,
                    output_path: Some("out.mp4".into()),
                    output_count: Some(1),
                    error_message: None,
                    item_results: Vec::new(),
                }
            },
        );

        assert_eq!(executed_ids, vec![id_3.clone()]);
        let state = ctrl.state_payload();
        assert!(!state.running);
        assert_eq!(state.jobs[0].status, QueueJobStatus::Pending);
        assert_eq!(state.jobs[1].status, QueueJobStatus::Pending);
        assert_eq!(state.jobs[2].status, QueueJobStatus::Completed);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn drain_all_pending_handles_missing_single_job_and_continues() {
        let dir = unique_test_dir("missing_continues");
        let missing = dir.join("missing.mp4").to_string_lossy().into_owned();
        let existing = dir.join("present.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(dir.join("queue.json")),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());

        ctrl.enqueue_job(None, make_compress_job("missing_job", &missing))
            .unwrap();
        ctrl.enqueue_job(None, make_compress_job("valid_job", &existing_str))
            .unwrap();

        let mut executed = Vec::new();
        ctrl.run_drain_loop_with(None, &runner, DrainMode::DrainAllPending, |job, _runner| {
            executed.push(job.title.clone());
            SyncJobOutcome {
                status: QueueJobStatus::Completed,
                output_path: Some("valid_out.mp4".into()),
                output_count: Some(1),
                error_message: None,
                item_results: Vec::new(),
            }
        });

        assert_eq!(executed, vec!["Compress valid_job".to_string()]);
        let state = ctrl.state_payload();
        assert_eq!(state.jobs[0].status, QueueJobStatus::Failed);
        assert!(state.jobs[0]
            .error_message
            .as_deref()
            .unwrap_or("")
            .contains("Missing source file"));
        assert_eq!(state.jobs[1].status, QueueJobStatus::Completed);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pause_after_current_stops_before_next_pending() {
        let dir = unique_test_dir("pause_after");
        let existing = dir.join("clip.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(dir.join("queue.json")),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());

        ctrl.enqueue_job(None, make_compress_job("j1", &existing_str))
            .unwrap();
        ctrl.enqueue_job(None, make_compress_job("j2", &existing_str))
            .unwrap();

        let mut executed = Vec::new();
        ctrl.run_drain_loop_with(None, &runner, DrainMode::DrainAllPending, |job, _runner| {
            executed.push(job.title.clone());
            ctrl.pause_after_current(None).unwrap();
            SyncJobOutcome {
                status: QueueJobStatus::Completed,
                output_path: Some("out1.mp4".into()),
                output_count: Some(1),
                error_message: None,
                item_results: Vec::new(),
            }
        });

        assert_eq!(executed, vec!["Compress j1".to_string()]);
        let state = ctrl.state_payload();
        assert!(!state.running);
        assert!(!state.pause_after_current);
        assert_eq!(state.jobs[0].status, QueueJobStatus::Completed);
        assert_eq!(state.jobs[1].status, QueueJobStatus::Pending);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn shutdown_interrupt_marks_active_job_back_to_pending() {
        let dir = unique_test_dir("shutdown_pending");
        let queue_path = dir.join("queue.json");
        let existing = dir.join("clip.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(queue_path.clone()),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());

        ctrl.enqueue_job(None, make_compress_job("j1", &existing_str))
            .unwrap();

        ctrl.run_drain_loop_with(None, &runner, DrainMode::DrainAllPending, |_job, r| {
            ctrl.begin_shutdown();
            r.cancel_and_cleanup();
            SyncJobOutcome {
                status: if r.cancelled.load(Ordering::SeqCst) {
                    QueueJobStatus::Cancelled
                } else {
                    QueueJobStatus::Completed
                },
                output_path: None,
                output_count: None,
                error_message: None,
                item_results: Vec::new(),
            }
        });

        let saved: QueueSnapshot = load_and_sanitize_queue_from(&queue_path);
        assert_eq!(saved.jobs.len(), 1);
        assert_eq!(saved.jobs[0].status, QueueJobStatus::Pending);
        assert_eq!(
            saved.jobs[0].error_message.as_deref(),
            Some(INTERRUPTED_ERROR_MESSAGE)
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn retry_partial_convert_narrows_payload_to_failed_items_only() {
        let dir = unique_test_dir("retry_partial");
        let queue_path = dir.join("queue.json");
        let ok_1 = dir.join("ok1.mp4");
        let ok_2 = dir.join("ok2.mp4");
        let bad_3 = dir.join("bad3.mp4");
        fs::write(&ok_1, b"1").unwrap();
        fs::write(&ok_2, b"2").unwrap();
        fs::write(&bad_3, b"3").unwrap();
        let p1 = ok_1.to_string_lossy().into_owned();
        let p2 = ok_2.to_string_lossy().into_owned();
        let p3 = bad_3.to_string_lossy().into_owned();

        let job = QueuedJobRecord {
            id: "conv-partial".into(),
            created_at_ms: 100,
            updated_at_ms: 200,
            started_at_ms: Some(110),
            finished_at_ms: Some(200),
            status: QueueJobStatus::Failed,
            kind: QueueJobKind::ConvertMedia,
            title: "Convert 3 files".into(),
            subtitle: "MKV".into(),
            source_paths: vec![p1.clone(), p2.clone(), p3.clone()],
            missing_sources: vec![],
            payload: QueuedJobPayload::ConvertMedia {
                items: vec![
                    ConvertJobInput {
                        input_path: p1.clone(),
                        output_stem: "ok1".into(),
                        output_dir: String::new(),
                    },
                    ConvertJobInput {
                        input_path: p2.clone(),
                        output_stem: "ok2".into(),
                        output_dir: String::new(),
                    },
                    ConvertJobInput {
                        input_path: p3.clone(),
                        output_stem: "bad3".into(),
                        output_dir: String::new(),
                    },
                ],
                ext: "mkv".into(),
                reencode: false,
                cover: None,
            },
            output_path: Some("ok1.mkv".into()),
            output_count: Some(2),
            error_message: Some("2 converted · 1 failed".into()),
            item_results: Some(vec![
                QueueItemResult {
                    input_path: p1,
                    output_path: Some("ok1.mkv".into()),
                    status: QueueItemStatus::Completed,
                    error: None,
                },
                QueueItemResult {
                    input_path: p2,
                    output_path: Some("ok2.mkv".into()),
                    status: QueueItemStatus::Completed,
                    error: None,
                },
                QueueItemResult {
                    input_path: p3.clone(),
                    output_path: None,
                    status: QueueItemStatus::Failed,
                    error: Some("FFmpeg failed".into()),
                },
            ]),
        };

        write_atomic_json(
            &queue_path,
            &QueueSnapshot {
                schema_version: CURRENT_SCHEMA_VERSION,
                updated_at_ms: 200,
                jobs: vec![job],
            },
        )
        .unwrap();

        let ctrl = QueueController::with_paths_for_test(
            Some(queue_path),
            Some(dir.join("session.json")),
        );
        ctrl.load_session_and_queue();

        let state = ctrl.retry_job(None, "conv-partial").unwrap();
        assert_eq!(state.jobs.len(), 1);
        let retried = &state.jobs[0];
        assert_eq!(retried.status, QueueJobStatus::Pending);
        assert!(retried.error_message.is_none());
        assert!(retried.item_results.is_none());
        assert_eq!(retried.source_paths, vec![p3.clone()]);
        match &retried.payload {
            QueuedJobPayload::ConvertMedia { items, .. } => {
                assert_eq!(items.len(), 1);
                assert_eq!(items[0].input_path, p3);
            }
            other => panic!("unexpected payload: {other:?}"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn preexisting_cancel_before_drain_does_not_overwrite_cancelled_flag() {
        let dir = unique_test_dir("cancel_preserved");
        let existing = dir.join("clip.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(dir.join("queue.json")),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());

        ctrl.enqueue_job(None, make_compress_job("j1", &existing_str))
            .unwrap();

        // Simulate cancel_and_cleanup() arriving before run_drain_loop_with executes the job.
        runner.cancel_and_cleanup();

        let mut executed = 0usize;
        ctrl.run_drain_loop_with(None, &runner, DrainMode::DrainAllPending, |_job, _r| {
            executed += 1;
            SyncJobOutcome {
                status: QueueJobStatus::Completed,
                output_path: Some("out.mp4".into()),
                output_count: Some(1),
                error_message: None,
                item_results: Vec::new(),
            }
        });

        assert_eq!(executed, 0);
        assert!(runner.cancelled.load(Ordering::SeqCst));
        let state = ctrl.state_payload();
        assert!(!state.running);
        assert_eq!(state.jobs[0].status, QueueJobStatus::Pending);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn worker_claim_fails_fast_when_busy_without_joining_or_persisting() {
        let dir = unique_test_dir("claim_fail_fast");
        let queue_path = dir.join("queue.json");
        let existing = dir.join("clip.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();

        let ctrl = QueueController::with_paths_for_test(
            Some(queue_path.clone()),
            Some(dir.join("session.json")),
        );
        let runner = Arc::new(JobRunnerState::default());
        let metadata = MetadataController::default();

        // Simulate an active worker holding worker_handle and runner.running.
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        runner.running.store(true, Ordering::SeqCst);
        {
            let mut wh = ctrl.worker_handle.lock().unwrap();
            *wh = Some(std::thread::spawn(move || {
                let _ = rx.recv();
            }));
        }

        // Acquiring the claim must fail immediately without blocking on worker_handle.join()
        // and without writing any Pending job to queue.json.
        let attempt = (|| -> Result<(), String> {
            let _claim = WorkerClaim::acquire(&ctrl, runner.clone(), &metadata)?;
            ctrl.enqueue_job(None, make_compress_job("should_not_exist", &existing_str))?;
            Ok(())
        })();

        assert_eq!(
            attempt.unwrap_err(),
            "Another FFmpeg job is already running."
        );
        assert!(ctrl.state_payload().jobs.is_empty());
        assert!(!queue_path.exists());

        let _ = tx.send(());
        ctrl.join_worker();
        let _ = fs::remove_dir_all(&dir);
    }
}
