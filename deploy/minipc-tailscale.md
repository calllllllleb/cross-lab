# MiniPC 上部署 GAN Cross Lab

## 1. 检查端口

在 MiniPC 执行以下命令。先确认 `alasmonitor` 当前使用的 HTTPS 端口和路径。本机已查到 `8443` 上的 `/` 和 `/stream` 代理，因此下文使用独立的 HTTPS 端口 `8444`。部署前再次确认端口空闲。如果 `8444` 已占用，可选空闲的 `9443`。如果本机 `4173` 已占用，修改服务模板中的 `PORT`、本机检查命令和反代目标。

```bash
tailscale serve status
sudo ss -ltn '( sport = :4173 or sport = :8443 or sport = :8444 or sport = :9443 )'
node --version
```

MiniPC 需要系统级 Node.js 22.12 或更新版本。若未安装，可在这台 x86-64 MiniPC 上按下列命令安装官方 Node.js 22 二进制。[Node.js 22 官方发行文件](https://nodejs.org/download/release/latest-v22.x/)

```bash
(
  set -eu
  download=$(mktemp -d)
  trap 'rm -rf -- "$download"' EXIT
  cd "$download"
  release=https://nodejs.org/download/release/latest-v22.x
  curl -fsSLO "$release/SHASUMS256.txt"
  archive=$(awk '$2 ~ /-linux-x64\.tar\.xz$/ { print $2; exit }' SHASUMS256.txt)
  curl -fsSLO "$release/$archive"
  awk -v archive="$archive" '$2 == archive' SHASUMS256.txt | sha256sum -c -
  tar -xJOf "$archive" "${archive%.tar.xz}/bin/node" > node
  sudo install -m 0755 node /usr/local/bin/node
)
node --version
```

## 2. 构建并安装

在本机项目根目录执行，使用已配置的 `minipc` SSH 别名。

```sh
pnpm build
ssh minipc 'install -d -m 700 ~/gan-cross-lab-release'
scp -r server.mjs dist deploy/gan-cross-lab.service minipc:gan-cross-lab-release/
```

如需迁移本机训练记录，在本机额外执行这条命令，随后在首次启动前导入。

```sh
scp data/history.json minipc:gan-cross-lab-release/history.json
```

在 MiniPC 上安装并启动。迁移命令仅对尚无历史文件的服务执行导入。

```bash
cd ~/gan-cross-lab-release
id -u gan-cross-lab >/dev/null 2>&1 ||
  sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin gan-cross-lab
sudo install -d /opt/gan-cross-lab
sudo install -m 0644 server.mjs /opt/gan-cross-lab/server.mjs
sudo cp -r dist /opt/gan-cross-lab/
sudo install -m 0644 gan-cross-lab.service /etc/systemd/system/gan-cross-lab.service
if [ -f history.json ] && sudo test ! -e /var/lib/gan-cross-lab/history.json; then
  sudo install -d -m 0750 -o gan-cross-lab -g gan-cross-lab /var/lib/gan-cross-lab
  sudo install -m 0600 -o gan-cross-lab -g gan-cross-lab history.json /var/lib/gan-cross-lab/history.json
fi
sudo systemctl daemon-reload
sudo systemctl enable gan-cross-lab
sudo systemctl restart gan-cross-lab
curl -fsSI http://127.0.0.1:4173/
```

## 3. 启用 Tailscale HTTPS

在 MiniPC 执行。以下命令只在 `8444` 上配置本服务，在独立端口使用根路径。浏览器打开 `tailscale serve status` 显示的带端口 HTTPS 地址。首次启用 HTTPS 时按 Tailscale 的提示操作。使用自定义域名时，可在 systemd 环境中添加 `ALLOWED_HOSTS=lab.example.com`。多个域名用逗号分隔，条目也可带端口。[Tailscale Serve 命令文档](https://tailscale.com/docs/reference/tailscale-cli/serve)

```bash
sudo tailscale serve --bg --https=8444 http://127.0.0.1:4173
tailscale serve status
```

撤销本服务的 HTTPS 映射。部署时若换过端口，撤销时也使用相同端口。

```bash
sudo tailscale serve --https=8444 off
```

若在其他主机确认 `8443` 空闲，可改用该端口。

```bash
sudo tailscale serve --bg --https=8443 http://127.0.0.1:4173
```

撤销该端口的映射。

```bash
sudo tailscale serve --https=8443 off
```
