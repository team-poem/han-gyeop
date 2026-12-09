use std::{
    io,
    process::{Child, Command},
};

#[cfg(unix)]
pub struct WorkerGroup(libc::pid_t);

#[cfg(unix)]
impl WorkerGroup {
    pub fn spawn(cmd: &mut Command) -> io::Result<(Child, Self)> {
        use std::os::unix::process::CommandExt;

        let child = cmd.process_group(0).spawn()?;
        let group = Self(child.id() as libc::pid_t);
        Ok((child, group))
    }

    pub fn stop(&self) {
        // The negative PID addresses the group created by process_group(0).
        unsafe { libc::kill(-self.0, libc::SIGTERM) };
    }
}

#[cfg(windows)]
pub struct WorkerGroup(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl WorkerGroup {
    pub fn spawn(cmd: &mut Command) -> io::Result<(Child, Self)> {
        use std::os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::{ChildExt, CommandExt},
        };
        use windows_sys::Win32::System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::{ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED},
        };

        // This handle is not inheritable. Closing the host also closes the job.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        // The Windows venv launcher starts another Python process. Enroll it
        // before its first instruction so its descendants inherit the job.
        let mut child = cmd
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        let assigned =
            unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) };
        if assigned == 0
            || unsafe { ResumeThread(child.main_thread_handle().as_raw_handle()) } == u32::MAX
        {
            let error = io::Error::last_os_error();
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok((child, Self(job)))
    }

    pub fn stop(&self) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;

        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancels_worker_while_its_output_is_being_read() {
        #[cfg(windows)]
        let mut cmd = Command::new("ping.exe");
        #[cfg(unix)]
        let mut cmd = Command::new("sleep");
        #[cfg(windows)]
        cmd.args(["-n", "60", "127.0.0.1"]);
        #[cfg(unix)]
        cmd.arg("60");
        cmd.stdout(std::process::Stdio::piped());
        let (mut child, group) = WorkerGroup::spawn(&mut cmd).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        group.stop();
        assert!(!child.wait().unwrap().success());
    }
}
