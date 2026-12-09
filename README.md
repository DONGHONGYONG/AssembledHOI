# AssembledHOI 可视化验证平台

平台按中期报告第 3.3 节组织，首页的「中期报告」直接打开该节。

## 启动

在 GPU 服务器上的平台目录运行以下命令。

```bash
python server.py --port 8765 --gpu 0
```

浏览器打开 [http://127.0.0.1:8765](http://127.0.0.1:8765)。平台服务默认监听本机地址。通过 SSH 连接服务器时，可以转发该端口访问。

服务端使用 Python 标准库。在线生成默认调用同级 `gaussiandreamer` 项目和 `/usr/local/miniconda/envs/gaussiandreamer/bin/python` 环境。项目路径、环境和 GPU 编号可通过 `--project`、`--python` 和 `--gpu` 指定。默认优化至第 2,400 步并渲染 120 个视角。使用 NPZ 联合先验的场景沿用模型第 1,200 步的起点。用 `python server.py --help` 查看参数。

## 模块与数据

| 目录 | 内容 |
| --- | --- |
| `online_generation` | 22 个预设短语的初始化配置、GPU 任务、迭代回传和 CLIP 评估。生成结果及日志保存在 `.runs/<任务 ID>`。 |
| `sample_display_video` | `video_and_gsply` 存放原始视频。`video_and_gsply/gsply` 存放与视频同名的完整 PLY 副本，以及文件名带 `_preview.ply` 的采样点云。采样点云由同目录的完整 PLY 生成，用于浏览器拖拽预览。 |
| `comparative_validation` | AssembledHOI 的 10 组 SDS／VPA-SDS 同条件视频，GaussianDreamer 的 2 组报告图 8 截图，以及报告表 3、表 4 的整体实验指标。 |

在线生成与样例展示共用 `shared/scenes.json` 中的短语和顺序。在线任务使用 AssembledHOI 的标准 SDS。吉他变体使用各自的交互提示，咖啡和盾牌变体使用各自的 OBJ 人体先验。当前研究代码的 NPZ 分支用于单物体实验，平台启动器在独立任务进程中使用现有 NPZ 中的人体与物体联合先验。

AssembledHOI 的离线对照由 `gaussiandreamer/outputs/adoble_va_tsds_true_and_false` 中的对应任务提供。对照清单记录每个场景的原始任务目录和条件文本。逐场景 CLIP 分数使用对应任务的 120 张原始渲染图重新计算，整体指标取自中期报告表 3 和表 4。

点云预览在完整 PLY 的外表面体素上均匀取样，保留三个坐标轴方向的最外点，每个样例最多 16,000 点。采样 PLY 保留原始坐标，并从完整资产的颜色系数还原 RGB。更换 `gsply` 中的完整 PLY 后，可在安装了 NumPy 和 SciPy 的环境中运行 `python sample_display_video/build_previews.py` 重新生成采样 PLY 及旧版页面使用的 `previews`。缺少本地完整 PLY 时，旧下载接口可通过服务器的 `--archive` 参数读取原档案。


## GitHub 发布

论文首页由 `webpage` 分支根目录发布，平台位于该分支的 `visualization-platform/` 目录。静态站点提供样例视频、可拖拽的采样点云、对比验证与报告。提交在线生成任务需要按上文启动 GPU 服务。

[GitHub Release](https://github.com/DONGHONGYONG/AssembledHOI/releases/tag/visualization-platform-assets-v1) 提供全部 22 个完整 PLY。平台部署版通过 `sample-ply-download-base` 元数据链接到该 Release。若需在本地重新采样，把下载的同名完整 PLY 放入 `sample_display_video/video_and_gsply/gsply/`。
