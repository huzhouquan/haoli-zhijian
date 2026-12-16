# 澄川大学校园导览图

澄川大学和南园校区均为虚构。地图的校区布局、楼宇、道路、水系、路线、图例和编号由本项目原创绘制，用作公开仓库的生成样例。没有引用真实地理数据、客户图稿或第三方底图。

## 生成与验证

从工程根目录运行。开发版随项目提供，第三稿和前两稿均为无损 8 位 RGB PNG，尺寸及坐标系一致。默认随机种子是 `20261217`，用于布置绿地树木，各稿共用相同分布。

```powershell
uv sync --locked
uv run --locked python examples/generate_campus.py
uv run --locked python examples/generate_campus.py --size 16384
uv run --locked python tests/test_campus_samples.py
uv run --locked python tests/test_campus_samples.py --directory data/campus-full --size 16384
```

开发版生成到 [`frontend/public/samples/campus`](../frontend/public/samples/campus)，尺寸为 2048×2048。大图生成到 `data/campus-full`，尺寸为 16,384×16,384，生成目录已忽略。可用 `--output` 指定复现目录。生成器按 512 行绘制并压缩，大图以原始几何和字体重新绘制，验证器使用 Pillow 独立解码全图。大图比对时同时解码两稿，内存需求高于按条带生成。

| 稿次 | 设计变化 |
|---|---|
| 第一稿 | 初始导览图，信息楼房号 A203 |
| 第二稿 | 房号改为 A208，西苑至南广场的跨格步行路线向南挪动 |
| 第三稿 | 东入口箭头改为向北，远端图例同步改为「向北入馆」 |

精确的变化包围盒、变化像素数和 512×512 图块坐标见[仅供测试的坐标清单](../tests/campus_changes.json)。坐标以各尺寸原图左上角为原点，矩形边界左闭右开，图块索引从零开始，依次为列和行。浏览器演示使用独立编写的核对区域，其中保留了供校对员判断的周边内容。 [二次生成和逐像素比对结果](../evidence/p1/campus-generation.txt)

## 字体来源

随生成器提供的 `ChengchuanSans.ttf` 是 Noto Sans SC 的重新命名子集。源字体来自 [Google Fonts 固定修订](https://github.com/google/fonts/tree/2894aab31764f10f29c421bdfd2340d3b382d384/ofl/notosanssc)。用 FontTools `4.63.0` 固定 `wght=400`，保留制图脚本所用字形并修改字体名称。上游 TTF 的 SHA-256 为 `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`，随工程提供的子集 SHA-256 为 `0180d299414d2fabd0493d664e1ee23a8a0c9c8ac49b7a0b95896a08af8985f1`。字体的完整授权为 [SIL Open Font License 1.1](./fonts/OFL.txt)。
