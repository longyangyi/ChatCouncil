import { Countdown } from "./Countdown.jsx";
import * as React from "react";
import { Button, Spin, message } from "antd";
import {
  CheckCircleFilled,
  CloseCircleFilled,
  CopyOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { PlatformLogo } from "../platforms/PlatformLogo.jsx";
import { describeJob, useCopy, recoveryType } from "./copy.js";
import { live, running } from "./session.js";


export function Copy({ text, children }) {
  const tr = useCopy();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(tr("已复制", "Copied"));
    } catch {
      message.error(tr("无法复制，请手动选择文字", "Select and copy the text manually."));
    }
  };
  return (
    <Button size="small" icon={<CopyOutlined />} onClick={copy}>
      {children}
    </Button>
  );
}

function Platform({ person }) {
  return (
    <span className="report-platform">
      <PlatformLogo appId={person.appId} name={person.name} />
      <span>{person.name}</span>
    </span>
  );
}
function Job({ job, person, names, count, kind, index, session, allowed, canRecover, times, automatic }) {
  const tr = useCopy();
  const [open, setOpen] = React.useState(false);
  const type = recoveryType(job);
  const active = live(job.stage);
  const isReview = kind === "review";
  const failed = job.stage === "failed";
  const canFix = allowed && !!job.packet && !job.ok && type !== "closed";
  const deadline = automatic && active && job.deadline > 0;
  const size = job.ok ? count : job.count;
  const [raw, setRaw] = React.useState("");
  const [error, setError] = React.useState("");
  function submit() {
    session.hold();
    const result = session.submitManual(kind, index, raw, job.packet.token);
    if (!result.ok) setError(result.error || tr("请核对本轮完整输出", "Check the full reply"));
  }
  const recover = (receiveOnly) => session.recover(kind, index, job.packet.token, receiveOnly);
  const label =
    type === "closed"
      ? describeJob(job, tr)
      : failed
        ? type === "output"
          ? tr("回复需补交", "Reply needed")
          : type === "uncertain"
            ? tr("待核对发送", "Check chat")
            : tr("发送失败", "Not sent")
        : job.manual
          ? tr("已手动录入", "Imported")
          : job.ok && !isReview
            ? tr("整合成功", "Complete")
            : describeJob(job, tr);
  return (
    <div className="job-entry">
      <details
        className="council-job"
        data-stage={job.stage}
        data-app-id={person.appId}
        data-kind={kind}
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          <div className="report-pair">
            <Platform person={person} />
            <span className="report-job-state">
              {active && job.stage !== "manualSend" ? (
                <Spin size="small" />
              ) : failed && type !== "closed" ? (
                <CloseCircleFilled />
              ) : job.ok ? (
                <CheckCircleFilled />
              ) : null}
              {label}
              {size != null && isReview && " " + size + "/" + count}
              {deadline && (
                <span className="job-clock">
                  <Countdown end={job.deadline} />
                  {tr("秒", "s")}
                </span>
              )}
            </span>
          </div>
        </summary>
        {open && (
          <div className="report-job-detail">
            {active && job.packet && (
              <div className="council-wrap">
                {deadline && (
                  <Button size="small" onClick={() => session.extend(job.packet.token)}>
                    {tr("延长 " + times[kind] + " 秒", "Add " + times[kind] + "s")}
                  </Button>
                )}
              </div>
            )}
            {job.ok && job.text && <pre dir="auto">{job.text}</pre>}
            {job.ranking && (
              <ol>
                {job.ranking.map((id) => (
                  <li key={id}>
                    <b>{names.get(id).name}</b>
                    <p>{job.comments[id]}</p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </details>
      {canRecover && canFix && (failed || open) && (
        <div className="fix-options">
          {failed && <p className="job-note">{describeJob(job, tr)}</p>}
          {failed && <Button className="retry-upload" size="small" disabled={!!raw.trim()}
            icon={<ReloadOutlined />} onClick={() => recover(false)}>
            {tr("清空并重新填充发送", "Clear, refill and send")}
          </Button>}
          <textarea
            className="manual-output"
            rows={4}
            aria-label={person.name + tr("完整输出", " full reply")}
            placeholder={tr("粘贴完整输出，保留 REVIEW 和 END REVIEW 标记", "Paste the full reply including both markers")}
            value={raw}
            onFocus={session.hold}
            onChange={(event) => {
              setRaw(event.target.value);
              setError("");
            }}
          />
          {error && <p role="alert" className="council-error">{error}</p>}
          <Button type="primary" className="submit-output" size="small" disabled={!raw.trim()} onClick={submit}>
            {tr("录入", "Import")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Standings({ scores, names, jobs }) {
  const tr = useCopy();
  const { rows, validCount } = scores;
  const ballots = jobs.filter((job) => job.ok);
  return (
    <details className="council-standings report-card" open>
      <summary>
        <div className="report-pair">
          <strong>{tr("排名", "Ranking")}</strong>
          <small>{tr("总分 / 他评均分", "Total / Peer avg.")}</small>
        </div>
      </summary>
      {rows.map(({ id, score, peerAverage, eligible }) => {
        const person = names.get(id);
        return (
          <div className="council-score" key={id} data-app-id={person.appId}>
            <span className="report-place">{rows.findIndex((row) => row.score === score) + 1}</span>
            <Platform person={person} />
            {!eligible && (
              <small>
                {live(jobs.find((j) => j.id === id)?.stage)
                  ? tr("未交票", "Pending")
                  : tr("未计票", "No vote")}
              </small>
            )}
            <span className="report-total">
              <strong data-total={score}>{score}</strong> / {peerAverage?.toFixed(2) ?? "–"}
            </span>
          </div>
        );
      })}
      {validCount > 0 && (
        <details className="report-matrix">
          <summary>{tr("评分明细", "Score matrix")}</summary>
          <div>
            <table>
              <thead>
                <tr>
                  <th>{tr("互评", "Judge")}</th>
                  {rows.map((row) => (
                    <th key={row.id}>{names.get(row.id).name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ballots.map((ballot) => (
                  <tr key={ballot.id}>
                    <th>{names.get(ballot.id).name}</th>
                    {rows.map((row) => (
                      <td key={row.id}>{rows.length - ballot.ranking.indexOf(row.id)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </details>
  );
}

export function Report({ session, state, automatic, times }) {
  const tr = useCopy();
  const { input, jobs, scores, phase, final, attempts, problem } = state;
  const scroll = React.useRef(null);
  const section = final ? "council-final" : attempts.length ? "writer-list"
    : phase === "decision" && scores?.validCount ? "council-standings" : "vote-list";
  React.useLayoutEffect(() => {
    const panel = scroll.current;
    const target = panel.querySelector("." + section);
    if (!target) return;
    const inset = parseFloat(getComputedStyle(panel).paddingTop);
    panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - inset;
  }, [section, input, attempts.length]);
  const busy = running(phase);
  const names = new Map(input.candidates.map((item) => [item.id, item]));
  const valid = jobs.filter((job) => job.ok).length;
  const leader = names.get(scores?.leaderId);
  const isFinal = attempts.length > 0;
  const next = scores?.rows.find(
    (row) => row.eligible && !attempts.some((job) => job.id === row.id),
  );
  const canConfirm = !!leader && ["reviewing", "decision", "cancelled"].includes(phase) && !isFinal;
  const end = state.awaitingAuto && automatic ? state.autoEnd : 0;
  React.useEffect(() => {
    if (!end || phase !== "decision" || !leader) return;
    const timer = setTimeout(
      () => {
        if (session.get().autoEnd === end) session.confirm(leader.id, true);
      },
      Math.max(0, end - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [end, phase, leader, session]);
  const phases = {
    reviewing: tr("正在互评", "Collecting votes"),
    decision: isFinal
      ? tr("整合未完成", "Synthesis incomplete")
      : !valid
        ? tr("等待补交", "No valid votes")
        : end
          ? tr("等待补交", "Waiting for corrections")
          : tr("可补交或使用当前排名", "Confirm synthesis"),
    finalizing: tr("正在整合", "Synthesizing"),
    done: tr("互评与结果", "Complete"),
    cancelled: tr("本轮已停止", "Stopped"),
  };
  const renderJobs = (list, kind) =>
    list.map((job, index) => (
      <Job
        key={job.packet?.token ?? job.id}
        job={job}
        person={names.get(job.id)}
        names={names}
        count={jobs.length}
        kind={kind}
        index={index}
        times={times}
        automatic={automatic}
        canRecover={kind === "review" || !busy}
        session={session}
        allowed={
          kind === "review"
            ? ["reviewing", "decision", "cancelled"].includes(phase)
            : ["finalizing", "decision", "cancelled"].includes(phase)
        }
      />
    ));
  const canUseNext = isFinal && next && !final;
  return (
    <section className="council-report">
      <header className="council-phase" role="status">
        <div className="report-pair">
          <strong>{phases[phase]}</strong>
          <span>
            {tr("有效票", "Valid votes")} {valid}/{jobs.length}
          </span>
        </div>
        {phase === "reviewing" && (
          <div className="report-progress" aria-hidden="true">
            {jobs.map((job) => (
              <span key={job.id} data-stage={job.stage} />
            ))}
          </div>
        )}
      </header>
      <div className="council-scroll" ref={scroll} data-current={section}>
        {problem === "unexpected" && (
          <p className="council-error">{describeJob({ errorCode: problem }, tr)}</p>
        )}
        <section className="report-card vote-list">
          <h4>{tr("互评与整合", "Reviews & drafts")}</h4>
          {renderJobs(jobs, "review")}
        </section>
        {valid > 0 && scores && <Standings scores={scores} names={names} jobs={jobs} />}
        {isFinal && (
          <section className="report-card writer-list">
            <h4>{tr("整合", "Synthesis")}</h4>
            {renderJobs(attempts, "final")}
          </section>
        )}
        {final && (
          <article className="council-final report-card">
            <div className="report-pair">
              <strong>
                {tr("结果", "Final answer")} · <Platform person={names.get(final.id)} />
              </strong>
              <Copy text={final.text}>{tr("复制", "Copy")}</Copy>
            </div>
            <p>{tr("按初答得分选取该模型的整合稿", "Draft selected by initial answer score")}</p>
            <pre dir="auto">{final.text}</pre>
          </article>
        )}
      </div>
      {(canConfirm || canUseNext) && (
        <footer className="council-actions">
          {canConfirm && (
            <div className="confirm-wrap">
              {end > 0 && (
                <div className="remaining" data-action="rank">
                  <span>
                    <Countdown end={end} /> {tr("秒后选取结果", "s to synthesis")}
                  </span>
                  <button className="wait-more" onClick={session.hold}>
                    {tr("暂停选取", "Pause synthesis")}
                  </button>
                </div>
              )}
              <Button
                type="primary"
                block
                className="confirm-final"
                data-app-id={leader.appId}
                onClick={() => session.confirm(leader.id)}
              >
                {tr("按当前排名出结果", "Use current ranking")} · {leader.name} ·{" "}
                {scores.rows.find((row) => row.id === leader.id)?.score}
                {tr(" 分", " pts")}
              </Button>
            </div>
          )}
          {!busy && canUseNext && (
            <Button block onClick={() => session.nextWriter(next.id)}>
              {tr(
                `改由 ${names.get(next.id).name} 整合`,
                `Try ${names.get(next.id).name}`,
              )}
            </Button>
          )}
        </footer>
      )}
    </section>
  );
}
