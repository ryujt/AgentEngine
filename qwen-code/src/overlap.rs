//! Bounded, order-preserving execution of several futures inside one task.
//!
//! `Overlap` keeps at most `width` jobs in flight, starts the next job as soon as one finishes
//! and hands results back strictly in job order. Nothing is spawned: dropping the batch drops
//! every unfinished job, which is the cancellation path.
use futures_util::{StreamExt, future::BoxFuture, stream::FuturesUnordered};
use std::future::Future;

pub struct Overlap<'a, T, L> {
    launch: L,
    /// Jobs still running. Finished results wait in `done`, so a slow head job never keeps a
    /// free slot from the next job.
    flight: FuturesUnordered<BoxFuture<'a, (usize, T)>>,
    done: Vec<Option<T>>,
    launched: usize,
    settled: usize,
    width: usize,
}

impl<'a, T, F, L> Overlap<'a, T, L>
where
    T: Send + 'a,
    L: FnMut(usize) -> F,
    F: Future<Output = T> + Send + 'a,
{
    /// `launch(index)` is called once per job, in index order, when a slot is free. It must move
    /// owned values into the future it returns; the future cannot borrow the closure itself.
    /// A `width` of zero is treated as one.
    pub fn new(count: usize, width: usize, launch: L) -> Self {
        let mut batch = Self {
            launch,
            flight: FuturesUnordered::new(),
            done: (0..count).map(|_| None).collect(),
            launched: 0,
            settled: 0,
            width: width.max(1),
        };
        batch.refill();
        batch
    }

    fn refill(&mut self) {
        while self.launched < self.done.len() && self.flight.len() < self.width {
            let index = self.launched;
            let job = (self.launch)(index);
            self.flight
                .push(Box::pin(async move { (index, job.await) }));
            self.launched += 1;
        }
    }

    /// The next result in job order, or `None` once every job has been handed out. Dropping the
    /// returned future loses nothing: a finished result is stored before the next await.
    pub async fn next(&mut self) -> Option<(usize, T)> {
        loop {
            let index = self.settled;
            if index == self.done.len() {
                return None;
            }
            if let Some(value) = self.done[index].take() {
                self.settled += 1;
                return Some((index, value));
            }
            // The job at `settled` is in flight here: jobs start in index order and a free slot
            // is refilled on every completion.
            let (finished, value) = self.flight.next().await?;
            self.done[finished] = Some(value);
            self.refill();
        }
    }

    /// Keeps the in-flight jobs moving while the caller is busy with something else (for example
    /// a blocked frame send). It never returns; race it against that other work.
    pub async fn drive(&mut self) {
        loop {
            match self.flight.next().await {
                Some((finished, value)) => {
                    self.done[finished] = Some(value);
                    self.refill();
                }
                None => std::future::pending::<()>().await,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tokio::sync::oneshot;

    type Open = Vec<Option<oneshot::Sender<()>>>;
    type Wait = Vec<Option<oneshot::Receiver<()>>>;
    /// One gate per job; a job finishes once its sender fires.
    fn gates(count: usize) -> (Open, Wait) {
        (0..count)
            .map(|_| {
                let (sender, receiver) = oneshot::channel();
                (Some(sender), Some(receiver))
            })
            .unzip()
    }

    #[tokio::test]
    async fn results_arrive_in_index_order_when_later_jobs_finish_first() {
        let (mut open, mut wait) = gates(3);
        let mut batch = Overlap::new(3, 3, move |index| {
            let gate = wait[index].take().unwrap();
            async move {
                gate.await.unwrap();
                index * 10
            }
        });
        open[2].take().unwrap().send(()).unwrap();
        open[1].take().unwrap().send(()).unwrap();
        // Jobs 2 and 1 are finished and buffered, but job 0 is still the head.
        assert!(batch.next().now_or_never().is_none());
        open[0].take().unwrap().send(()).unwrap();
        assert_eq!(batch.next().await, Some((0, 0)));
        assert_eq!(batch.next().now_or_never(), Some(Some((1, 10))));
        assert_eq!(batch.next().now_or_never(), Some(Some((2, 20))));
        assert_eq!(batch.next().await, None);
    }

    #[tokio::test]
    async fn in_flight_never_exceeds_width() {
        let (mut open, mut wait) = gates(6);
        let launches = Arc::new(AtomicUsize::new(0));
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let (launched, running, highest) = (launches.clone(), active.clone(), peak.clone());
        let mut batch = Overlap::new(6, 2, move |index| {
            launched.fetch_add(1, Ordering::SeqCst);
            // Counted from launch, not first poll: a launched job already holds a slot.
            highest.fetch_max(running.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            let gate = wait[index].take().unwrap();
            let running = running.clone();
            async move {
                gate.await.unwrap();
                running.fetch_sub(1, Ordering::SeqCst);
                index
            }
        });
        let mut release = |index: usize| open[index].take().unwrap().send(()).unwrap();
        assert_eq!(launches.load(Ordering::SeqCst), 2);
        // A job behind the head finishes: nothing can be handed out, but its slot is reused.
        release(1);
        assert!(batch.next().now_or_never().is_none());
        assert_eq!(launches.load(Ordering::SeqCst), 3);
        assert_eq!(active.load(Ordering::SeqCst), 2);
        release(2);
        assert!(batch.next().now_or_never().is_none());
        assert_eq!(launches.load(Ordering::SeqCst), 4);
        release(0);
        assert_eq!(batch.next().await, Some((0, 0)));
        assert_eq!(launches.load(Ordering::SeqCst), 5);
        assert_eq!(batch.next().now_or_never(), Some(Some((1, 1))));
        assert_eq!(batch.next().now_or_never(), Some(Some((2, 2))));
        // Job 5 is released before it is launched; job 4 frees the slot it starts in.
        release(5);
        release(4);
        assert!(batch.next().now_or_never().is_none());
        assert_eq!(launches.load(Ordering::SeqCst), 6);
        assert_eq!(active.load(Ordering::SeqCst), 1);
        release(3);
        assert_eq!(batch.next().await, Some((3, 3)));
        assert_eq!(batch.next().await, Some((4, 4)));
        assert_eq!(batch.next().await, Some((5, 5)));
        assert_eq!(batch.next().await, None);
        assert_eq!(peak.load(Ordering::SeqCst), 2);
        assert_eq!(active.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn drive_keeps_jobs_moving_while_the_consumer_is_busy() {
        let (go, gate) = oneshot::channel::<()>();
        let (finished, signal) = oneshot::channel::<()>();
        let mut second = Some((gate, finished));
        let mut batch = Overlap::new(2, 2, move |index| {
            let second = if index == 1 { second.take() } else { None };
            async move {
                if let Some((gate, finished)) = second {
                    gate.await.unwrap();
                    finished.send(()).unwrap();
                }
                index
            }
        });
        assert_eq!(batch.next().await, Some((0, 0)));
        // Settling result 0 depends on job 1 making progress, and only `drive` polls job 1 now.
        let settle = async move {
            go.send(()).unwrap();
            signal.await.unwrap();
        };
        tokio::pin!(settle);
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::select! {
                biased;
                _ = &mut settle => {}
                _ = batch.drive() => unreachable!("drive never returns"),
            }
        })
        .await
        .expect("the sibling job must finish while the consumer is settling");
        // The result finished under `drive` and is handed out without further polling.
        assert_eq!(batch.next().now_or_never(), Some(Some((1, 1))));
        assert_eq!(batch.next().await, None);
    }

    #[tokio::test]
    async fn dropping_the_batch_drops_unfinished_jobs() {
        struct Guard(Arc<AtomicUsize>);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let launches = Arc::new(AtomicUsize::new(0));
        let dropped = Arc::new(AtomicUsize::new(0));
        let (launched, drops) = (launches.clone(), dropped.clone());
        let mut batch = Overlap::new(5, 3, move |index| {
            launched.fetch_add(1, Ordering::SeqCst);
            let guard = Guard(drops.clone());
            async move {
                let _guard = guard;
                if index != 1 {
                    std::future::pending::<()>().await;
                }
                index
            }
        });
        // Job 1 finishes behind the head and job 3 takes its slot; job 4 is never launched.
        assert!(batch.next().now_or_never().is_none());
        assert_eq!(launches.load(Ordering::SeqCst), 4);
        assert_eq!(dropped.load(Ordering::SeqCst), 1);
        drop(batch);
        // Jobs 0, 2 and 3 were started and unfinished; each is dropped with the batch.
        assert_eq!(dropped.load(Ordering::SeqCst), 4);
        assert_eq!(launches.load(Ordering::SeqCst), 4);
    }

    #[tokio::test]
    async fn jobs_may_borrow_caller_state_and_the_batch_stays_send() {
        fn send<T: Send>(value: T) -> T {
            value
        }
        let names = [String::from("first"), String::from("second!")];
        let names = &names;
        // A zero width still runs the jobs, one at a time.
        let mut batch = send(Overlap::new(2, 0, |index| async move {
            tokio::task::yield_now().await;
            names[index].len()
        }));
        assert_eq!(send(batch.next()).await, Some((0, 5)));
        assert_eq!(batch.next().await, Some((1, 7)));
        assert_eq!(batch.next().await, None);
    }
}
