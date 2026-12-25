// Worker threads for steps that take a compiler or a driver long. The transport itself belongs to the JavaScript thread,
// so a job carries everything it needs, and only that thread adds jobs and takes their results.
#ifndef DOE_JS_NODE_WORKERS_ABI_H
#define DOE_JS_NODE_WORKERS_ABI_H
#include <algorithm>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <system_error>
#include <thread>
#include <unordered_map>
#include <vector>

namespace doe {
struct Job {
    enum class State { Waiting, Running, Ended };
    State state = State::Waiting; // guarded by the lock of its pool
    virtual void run() = 0;
    virtual ~Job() = default;
};

class WorkerPool {
  public:
    static constexpr unsigned MaxThreads = 8; // a start with 129 shaders on Direct3D 12 gained up to 4

    ~WorkerPool() { stop(); }

    /** Calls wake(data) on a worker thread after every job. */
    void start(void (*wake)(void *), void *data) {
        wake_ = wake;
        wake_data_ = data;
        is_open_ = wake != nullptr;
    }

    /** The number of the new job, or 0 when no thread can run it. */
    uint32_t add(std::shared_ptr<Job> job) {
        if (!is_open_) return 0;
        const unsigned cores = std::thread::hardware_concurrency(), limit = std::clamp(cores, 2u, MaxThreads + 1) - 1;
        std::lock_guard<std::mutex> guard(lock_);
        if (idle_ <= waiting_.size() && threads_.size() < limit) {
            try {
                threads_.emplace_back([this] { work(); });
                idle_++;
            } catch (const std::system_error &) {
                if (threads_.empty()) return 0;
            }
        }
        do next_++; while (!next_ || jobs_.count(next_));
        waiting_.push_back(job);
        jobs_.emplace(next_, std::move(job));
        added_.notify_one();
        return next_;
    }

    /** Whether take() would return at once. */
    bool has_ended(uint32_t number) {
        std::lock_guard<std::mutex> guard(lock_);
        const auto found = jobs_.find(number);
        return found == jobs_.end() || found->second->state == Job::State::Ended;
    }

    /** Hands out a job that has ended. Runs it here when no thread has begun it, and otherwise waits for it. */
    std::shared_ptr<Job> take(uint32_t number) {
        std::unique_lock<std::mutex> guard(lock_);
        const auto found = jobs_.find(number);
        if (found == jobs_.end()) return nullptr;
        const std::shared_ptr<Job> job = found->second;
        jobs_.erase(found);
        if (job->state == Job::State::Waiting) {
            waiting_.erase(std::find(waiting_.begin(), waiting_.end(), job));
            guard.unlock();
            job->run();
            return job;
        }
        ended_.wait(guard, [&] { return job->state == Job::State::Ended; });
        return job;
    }

    /** Drops the jobs that no thread has begun and waits for the others. After it nothing calls wake. */
    void stop() {
        is_open_ = false;
        {
            std::lock_guard<std::mutex> guard(lock_);
            waiting_.clear();
            is_stopping_ = true;
        }
        added_.notify_all();
        for (std::thread &thread : threads_) thread.join();
        threads_.clear();
        jobs_.clear();
        idle_ = 0;
        is_stopping_ = false;
    }

  private:
    void work() {
        std::unique_lock<std::mutex> guard(lock_);
        for (;;) {
            added_.wait(guard, [this] { return is_stopping_ || !waiting_.empty(); });
            if (is_stopping_) return;
            const std::shared_ptr<Job> job = std::move(waiting_.front());
            waiting_.pop_front();
            job->state = Job::State::Running;
            idle_--;
            guard.unlock();
            job->run();
            guard.lock();
            job->state = Job::State::Ended;
            idle_++;
            ended_.notify_all();
            wake_(wake_data_);
        }
    }

    std::mutex lock_;
    std::condition_variable added_, ended_;
    std::deque<std::shared_ptr<Job>> waiting_;
    std::unordered_map<uint32_t, std::shared_ptr<Job>> jobs_; // until they are taken
    std::vector<std::thread> threads_;
    size_t idle_ = 0;
    uint32_t next_ = 0;
    bool is_open_ = false, is_stopping_ = false;
    void (*wake_)(void *) = nullptr;
    void *wake_data_ = nullptr;
};
} // namespace doe

#endif
