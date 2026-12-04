import { spawn } from 'node:child_process';

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const devArguments = process.argv.includes('--lan') ? ['run', 'dev', '--', '--host', '0.0.0.0'] : ['run', 'dev'];
const processes = [
  spawn(npmCommand, ['run', 'ai-server'], { stdio: 'inherit', shell: true }),
  spawn(npmCommand, devArguments, { stdio: 'inherit', shell: true })
];

const stopAll = () => {
  processes.forEach((child) => child.kill());
};

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
process.on('exit', stopAll);